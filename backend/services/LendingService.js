const { db } = require('../config/firebase');
const { financialYearOf, todayIst, allocateDocumentNumber } = require('../utils/documentNumber');
const {
  PURCHASE_FLOW, QUANTITY_EPSILON, roundQuantity, PurchaseError, by, collections, isIsoDate, requireKey
} = require('./PurchaseCommon');

const REF_TYPE = 'Lending';
const PARTY_COLLECTIONS = { customer: 'customers', supplier: 'suppliers' };

// Returnable (lending) delivery notes. Raw materials lent to another manufacturer. The delivery note is the only
// document: issuing it takes the stock out (Debit rows in the Stock_Entry ledger, in the same transaction that checks
// the stock), each return puts stock back (Credit rows), and a balance that will not come back can be settled with a
// reason. Nothing is deleted; cancelling is only possible before anything has come back.
class LendingService {
  // The borrower as printed on the note, copied from the customer or supplier master
  static partySnapshot(party) {
    const addresses = Array.isArray(party.addresses) ? party.addresses : [];
    const first = addresses.find((entry) => entry.type === 'shipping') || addresses.find((entry) => entry.type === 'billing') || {};
    return {
      code: party.code,
      name: party.name,
      gstin: party.gstin || '',
      phone: party.phone || '',
      address: party.address || [first.line1, first.line2].filter(Boolean).join(', '),
      city: party.city || first.city || '',
      state: party.state || first.state || '',
      pincode: party.pincode || first.pincode || ''
    };
  }

  async resolveParty(partyType, partyId) {
    const collection = PARTY_COLLECTIONS[partyType];
    if (!collection) throw new PurchaseError('VALIDATION', 'Choose whether the borrower is a customer or a supplier');
    const snapshot = await db.collection(collection).doc(String(partyId || 'missing')).get();
    if (!snapshot.exists) throw new PurchaseError('VALIDATION', `Select the ${partyType}`);
    return { id: snapshot.id, ...snapshot.data() };
  }

  ledgerRow({ line, entryType, quantity, note, doc, actor }) {
    return {
      materialCode: line.materialCode,
      materialName: line.materialName,
      supplierCode: '',
      materialFlow: PURCHASE_FLOW,
      quantity,
      unit: line.unit,
      entryType,
      createdBy: by(actor),
      userFirstName: actor.firstName || 'Unknown',
      createdAt: new Date().toISOString(),
      refType: REF_TYPE,
      refId: doc.id,
      refNumber: doc.lnNumber,
      refNote: note
    };
  }

  static balanceOf(snapshot) {
    let balance = 0;
    snapshot.forEach((row) => {
      const { entryType, quantity } = row.data();
      balance += (entryType === 'Credit' ? 1 : entryType === 'Debit' ? -1 : 0) * (parseFloat(quantity) || 0);
    });
    return balance;
  }

  static outstandingOf(line) {
    return roundQuantity(line.quantity - (line.returnedQty || 0) - (line.settledQty || 0));
  }

  static statusOf(lines) {
    if (lines.every((line) => LendingService.outstandingOf(line) <= QUANTITY_EPSILON)) return 'Closed';
    return lines.some((line) => (line.returnedQty || 0) > QUANTITY_EPSILON) ? 'Partly returned' : 'Issued';
  }

  static decorate(note) {
    const today = todayIst();
    const open = ['Issued', 'Partly returned'].includes(note.status);
    const overdue = open && Boolean(note.expectedReturnDate) && note.expectedReturnDate < today;
    const daysOverdue = overdue ? Math.round((new Date(`${today}T00:00:00Z`) - new Date(`${note.expectedReturnDate}T00:00:00Z`)) / 86400000) : 0;
    return { ...note, overdue, daysOverdue };
  }

  // Raw materials that can be lent, with the stock on hand
  async lendableMaterials() {
    const [materialSnapshot, ledgerSnapshot] = await Promise.all([
      collections.materials().where('materialFlow', '==', PURCHASE_FLOW).get(),
      collections.ledger().get()
    ]);
    const balances = {};
    ledgerSnapshot.forEach((doc) => {
      const { materialCode, entryType, quantity } = doc.data();
      balances[materialCode] = (balances[materialCode] || 0) + (entryType === 'Credit' ? 1 : entryType === 'Debit' ? -1 : 0) * (parseFloat(quantity) || 0);
    });
    return materialSnapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((material) => !['archived', 'deleted'].includes(material.status))
      .map((material) => ({
        id: material.id,
        materialCode: material.materialCode,
        materialName: material.materialName,
        catNo: material.catNo || '',
        unit: material.unit || 'EA',
        inStock: Math.max(0, roundQuantity(balances[material.materialCode] || 0))
      }))
      .sort((a, b) => String(a.materialCode).localeCompare(String(b.materialCode), undefined, { numeric: true }));
  }

  async create(input, actor, idempotencyKey) {
    requireKey(idempotencyKey);
    const party = await this.resolveParty(input.partyType, input.partyId);
    if (!Array.isArray(input.lines) || input.lines.length === 0) throw new PurchaseError('VALIDATION', 'Add at least one material');

    const today = todayIst();
    const issueDate = isIsoDate(input.issueDate) ? input.issueDate : today;
    if (issueDate > today) throw new PurchaseError('VALIDATION', 'The date cannot be in the future');
    const expectedReturnDate = isIsoDate(input.expectedReturnDate) ? input.expectedReturnDate : '';
    if (expectedReturnDate && expectedReturnDate < issueDate) throw new PurchaseError('VALIDATION', 'The expected return date cannot be before the issue date');

    const seen = new Set();
    const lines = [];
    for (const [index, entry] of input.lines.entries()) {
      const quantity = Number(entry.quantity);
      if (!(quantity > 0) || roundQuantity(quantity) !== quantity) {
        throw new PurchaseError('VALIDATION', `Line ${index + 1}: quantity must be greater than 0 (up to 3 decimals)`);
      }
      const snapshot = await collections.materials().doc(String(entry.materialId || 'missing')).get();
      if (!snapshot.exists) throw new PurchaseError('VALIDATION', `Line ${index + 1}: select a material`);
      const material = { id: snapshot.id, ...snapshot.data() };
      if (material.materialFlow !== PURCHASE_FLOW || ['archived', 'deleted'].includes(material.status)) {
        throw new PurchaseError('VALIDATION', `${material.materialName} cannot be lent (only active raw materials)`);
      }
      if (seen.has(material.id)) throw new PurchaseError('VALIDATION', `${material.materialName} is added twice - combine it into one line`);
      seen.add(material.id);
      lines.push({
        lineNo: index + 1, materialId: material.id, materialCode: material.materialCode, materialName: material.materialName,
        catNo: material.catNo || '', unit: material.unit || 'EA', quantity, returnedQty: 0, settledQty: 0
      });
    }

    const noteRef = db.collection('lending_notes').doc();
    const requestRef = collections.requests().doc(`ln-${idempotencyKey}`);
    const financialYear = financialYearOf(issueDate);

    return db.runTransaction(async (transaction) => {
      const replay = await transaction.get(requestRef);
      if (replay.exists) return { ...replay.data().result, replayed: true };
      const numbering = await allocateDocumentNumber(db, transaction, 'LN', financialYear);

      // Every line must be in stock. Nothing is written if any line is short.
      const short = [];
      for (const line of lines) {
        const rows = await transaction.get(collections.ledger().where('materialCode', '==', line.materialCode));
        const available = LendingService.balanceOf(rows);
        if (line.quantity > available + QUANTITY_EPSILON) {
          short.push({ materialCode: line.materialCode, materialName: line.materialName, requested: line.quantity, available: Math.max(0, roundQuantity(available)) });
        }
      }
      if (short.length) throw new PurchaseError('INSUFFICIENT_STOCK', 'Not enough stock to lend', short);

      const now = new Date().toISOString();
      const note = {
        id: noteRef.id,
        lnNumber: numbering.documentNumber,
        financialYear,
        partyType: input.partyType,
        partyId: party.id,
        party: LendingService.partySnapshot(party),
        issueDate,
        expectedReturnDate,
        vehicleNumber: String(input.vehicleNumber || '').trim().toUpperCase().slice(0, 20),
        notes: String(input.notes || '').trim().slice(0, 500),
        operator: actor.firstName || actor.email || 'system',
        lines,
        returns: [],
        status: 'Issued',
        version: 1,
        history: [{ at: now, by: by(actor), action: 'Issued' }],
        createdAt: now, createdBy: by(actor), updatedAt: now, updatedBy: by(actor)
      };

      numbering.commit();
      transaction.set(noteRef, note);
      lines.forEach((line) => {
        transaction.set(collections.ledger().doc(), this.ledgerRow({ line, entryType: 'Debit', quantity: line.quantity, note: `Lent to ${party.name}`, doc: note, actor }));
      });
      transaction.set(requestRef, { result: note, timestamp: now });
      return note;
    });
  }

  async getById(id) {
    const snapshot = await db.collection('lending_notes').doc(String(id)).get();
    return snapshot.exists ? LendingService.decorate({ id: snapshot.id, ...snapshot.data() }) : null;
  }

  async list({ search = '', status = 'all' } = {}) {
    const snapshot = await db.collection('lending_notes').get();
    const term = search.trim().toLowerCase();
    return snapshot.docs
      .map((doc) => LendingService.decorate({ id: doc.id, ...doc.data() }))
      .filter((note) => {
        if (status === 'all') return true;
        if (status === 'Open') return ['Issued', 'Partly returned'].includes(note.status);
        if (status === 'Overdue') return note.overdue;
        return note.status === status;
      })
      .filter((note) => !term || [note.lnNumber, note.party?.name, note.party?.code].some((v) => String(v || '').toLowerCase().includes(term)))
      .map(({ lines, returns, history, ...summary }) => ({
        ...summary,
        lineCount: lines.length,
        outstanding: roundQuantity(lines.reduce((sum, line) => sum + LendingService.outstandingOf(line), 0))
      }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  // What is still lent out: one row per note line with a balance
  async outstanding() {
    const snapshot = await db.collection('lending_notes').get();
    const rows = [];
    snapshot.docs.map((doc) => LendingService.decorate({ id: doc.id, ...doc.data() })).forEach((note) => {
      if (!['Issued', 'Partly returned'].includes(note.status)) return;
      note.lines.forEach((line) => {
        const balance = LendingService.outstandingOf(line);
        if (balance <= QUANTITY_EPSILON) return;
        rows.push({
          noteId: note.id, lnNumber: note.lnNumber, issueDate: note.issueDate, expectedReturnDate: note.expectedReturnDate,
          overdue: note.overdue, daysOverdue: note.daysOverdue, party: note.party, materialCode: line.materialCode,
          materialName: line.materialName, unit: line.unit, lent: line.quantity, returned: line.returnedQty || 0, outstanding: balance
        });
      });
    });
    return rows.sort((a, b) => String(a.party.name).localeCompare(String(b.party.name)) || String(a.issueDate).localeCompare(String(b.issueDate)));
  }

  // Goods coming back: adds the quantities to stock. Partial returns are allowed; more than the balance is not.
  async recordReturn(id, input, actor) {
    const today = todayIst();
    const returnDate = isIsoDate(input.returnDate) ? input.returnDate : today;
    if (returnDate > today) throw new PurchaseError('VALIDATION', 'The return date cannot be in the future');
    if (!Array.isArray(input.lines) || input.lines.length === 0) throw new PurchaseError('VALIDATION', 'Enter the quantity returned for at least one material');

    const seen = new Set();
    const requested = input.lines.map((entry) => {
      const lineNo = Number(entry.lineNo);
      const quantity = Number(entry.quantity);
      if (seen.has(lineNo)) throw new PurchaseError('VALIDATION', `Line ${lineNo} appears twice`);
      seen.add(lineNo);
      if (!(quantity > 0) || roundQuantity(quantity) !== quantity) throw new PurchaseError('VALIDATION', `Line ${lineNo}: quantity must be greater than 0 (up to 3 decimals)`);
      return { lineNo, quantity };
    });

    const noteRef = db.collection('lending_notes').doc(String(id));
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(noteRef);
      if (!snapshot.exists) throw new PurchaseError('NOT_FOUND', 'Delivery note not found');
      const note = { id: String(id), ...snapshot.data() };
      if (!['Issued', 'Partly returned'].includes(note.status)) throw new PurchaseError('LOCKED', `A ${note.status.toLowerCase()} note has nothing left to return`);
      if (returnDate < note.issueDate) throw new PurchaseError('VALIDATION', 'The return date cannot be before the issue date');
      if (Number(input.version) !== note.version) throw new PurchaseError('CONFLICT', 'This note was changed by someone else. Reload it and try again.');

      const problems = [];
      requested.forEach((entry) => {
        const line = note.lines.find((candidate) => candidate.lineNo === entry.lineNo);
        if (!line) throw new PurchaseError('VALIDATION', `Line ${entry.lineNo} does not exist`);
        const balance = LendingService.outstandingOf(line);
        if (entry.quantity > balance + QUANTITY_EPSILON) problems.push({ lineNo: entry.lineNo, materialName: line.materialName, requested: entry.quantity, remaining: balance });
      });
      if (problems.length) throw new PurchaseError('OVER_RETURN', 'More than the outstanding quantity was entered', problems);

      const now = new Date().toISOString();
      const lines = note.lines.map((line) => {
        const back = requested.find((entry) => entry.lineNo === line.lineNo);
        return back ? { ...line, returnedQty: roundQuantity((line.returnedQty || 0) + back.quantity) } : line;
      });
      const updated = {
        ...note,
        lines,
        returns: [...(note.returns || []), { id: `r${(note.returns || []).length + 1}`, date: returnDate, at: now, by: by(actor), note: String(input.note || '').trim().slice(0, 200), lines: requested }],
        status: LendingService.statusOf(lines),
        version: note.version + 1,
        history: [...note.history, { at: now, by: by(actor), action: 'Return recorded' }],
        updatedAt: now, updatedBy: by(actor)
      };
      transaction.set(noteRef, updated);
      requested.forEach((entry) => {
        const line = note.lines.find((candidate) => candidate.lineNo === entry.lineNo);
        transaction.set(collections.ledger().doc(), this.ledgerRow({ line, entryType: 'Credit', quantity: entry.quantity, note: `Returned by ${note.party.name}`, doc: note, actor }));
      });
      return LendingService.decorate(updated);
    });
  }

  // The balance will not come back (paid for, replaced or used up). No stock movement; the note closes.
  async settle(id, reason, actor) {
    if (!String(reason || '').trim()) throw new PurchaseError('VALIDATION', 'A reason is required');
    const noteRef = db.collection('lending_notes').doc(String(id));
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(noteRef);
      if (!snapshot.exists) throw new PurchaseError('NOT_FOUND', 'Delivery note not found');
      const note = { id: String(id), ...snapshot.data() };
      if (!['Issued', 'Partly returned'].includes(note.status)) throw new PurchaseError('LOCKED', 'This note has nothing left to settle');
      const now = new Date().toISOString();
      const lines = note.lines.map((line) => ({ ...line, settledQty: roundQuantity((line.settledQty || 0) + LendingService.outstandingOf(line)) }));
      const updated = {
        ...note, lines, status: 'Closed', settleReason: reason.trim(), version: note.version + 1,
        history: [...note.history, { at: now, by: by(actor), action: 'Balance settled without return', note: reason.trim() }],
        updatedAt: now, updatedBy: by(actor)
      };
      transaction.set(noteRef, updated);
      return LendingService.decorate(updated);
    });
  }

  // Only before anything has come back: the stock is given back with reversing Credit rows
  async cancel(id, reason, actor) {
    if (!String(reason || '').trim()) throw new PurchaseError('VALIDATION', 'A cancellation reason is required');
    const noteRef = db.collection('lending_notes').doc(String(id));
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(noteRef);
      if (!snapshot.exists) throw new PurchaseError('NOT_FOUND', 'Delivery note not found');
      const note = { id: String(id), ...snapshot.data() };
      if (note.status === 'Cancelled') throw new PurchaseError('LOCKED', 'This note is already cancelled');
      if (note.lines.some((line) => (line.returnedQty || 0) > 0 || (line.settledQty || 0) > 0)) {
        throw new PurchaseError('LOCKED', 'Part of this note has already been returned or settled, so it cannot be cancelled');
      }
      const now = new Date().toISOString();
      const updated = {
        ...note, status: 'Cancelled', cancelReason: reason.trim(), cancelledAt: now, version: note.version + 1,
        history: [...note.history, { at: now, by: by(actor), action: 'Cancelled', note: reason.trim() }], updatedAt: now, updatedBy: by(actor)
      };
      transaction.set(noteRef, updated);
      note.lines.forEach((line) => {
        transaction.set(collections.ledger().doc(), this.ledgerRow({ line, entryType: 'Credit', quantity: line.quantity, note: 'Delivery note cancelled', doc: note, actor }));
      });
      return LendingService.decorate(updated);
    });
  }
}

module.exports = LendingService;
