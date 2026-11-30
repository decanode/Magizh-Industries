const { db } = require('../config/firebase');
const { financialYearOf, todayIst, allocateDocumentNumber } = require('../utils/documentNumber');
const { priceLines } = require('../utils/salesOrderPricing');
const { derivePurchaseStatus } = require('../utils/purchaseStatus');
const { QUANTITY_EPSILON, roundQuantity, PurchaseError, by, collections, isIsoDate, requireKey } = require('./PurchaseCommon');

const REF_TYPE = 'PurchaseReceipt';

// Goods receipts: the supplier's delivery challan recorded against a purchase order. Receiving adds the quantities to
// stock (Credit rows in the Stock_Entry ledger, in the same transaction); cancelling takes them out again, but only
// if that stock is still there. One order can have many receipts; each later gets its own purchase invoice.
class PurchaseReceiptService {
  static headerFields(input) {
    const text = (value) => String(value || '').trim();
    const supplierDcNumber = text(input.supplierDcNumber).slice(0, 40);
    if (!supplierDcNumber) throw new PurchaseError('VALIDATION', "Enter the supplier's delivery challan number");
    const today = todayIst();
    const receivedDate = isIsoDate(input.receivedDate) ? input.receivedDate : today;
    if (receivedDate > today) throw new PurchaseError('VALIDATION', 'The received date cannot be in the future');
    return {
      supplierDcNumber,
      supplierDcDate: isIsoDate(input.supplierDcDate) ? input.supplierDcDate : receivedDate,
      receivedDate,
      vehicleNumber: text(input.vehicleNumber).toUpperCase().slice(0, 20),
      notes: text(input.notes).slice(0, 500)
    };
  }

  ledgerRow({ line, entryType, quantity, receipt, supplier, actor, note }) {
    return {
      materialCode: line.materialCode,
      materialName: line.materialName,
      supplierCode: supplier.code || '',
      materialFlow: 'BOM',
      quantity,
      unit: line.unit,
      entryType,
      createdBy: by(actor),
      userFirstName: actor.firstName || 'Unknown',
      createdAt: new Date().toISOString(),
      refType: REF_TYPE,
      refId: receipt.id,
      refNumber: receipt.grnNumber,
      refNote: note
    };
  }

  async create(orderId, input, actor, idempotencyKey) {
    requireKey(idempotencyKey);
    if (!Array.isArray(input.lines) || input.lines.length === 0) throw new PurchaseError('VALIDATION', 'Choose at least one item received');
    const header = PurchaseReceiptService.headerFields(input);

    const seen = new Set();
    const requested = input.lines.map((line, index) => {
      const lineNo = Number(line.lineNo);
      const quantity = Number(line.quantity);
      if (seen.has(lineNo)) throw new PurchaseError('VALIDATION', `Order line ${lineNo} appears twice`);
      seen.add(lineNo);
      if (!(quantity > 0) || roundQuantity(quantity) !== quantity) {
        throw new PurchaseError('VALIDATION', `Line ${index + 1}: quantity must be greater than 0 (up to 3 decimals)`);
      }
      return { lineNo, quantity };
    });

    const orderRef = collections.orders().doc(String(orderId));
    const preview = await orderRef.get();
    if (!preview.exists) throw new PurchaseError('NOT_FOUND', 'Purchase order not found');
    // The same supplier challan number cannot be booked twice
    const sameSupplier = await collections.receipts().where('supplierId', '==', preview.data().supplierId).get();
    if (sameSupplier.docs.some((d) => d.data().status === 'Created' && d.data().supplierDcNumber.toLowerCase() === header.supplierDcNumber.toLowerCase())) {
      throw new PurchaseError('VALIDATION', `Delivery challan ${header.supplierDcNumber} from this supplier has already been received`);
    }

    const receiptRef = collections.receipts().doc();
    const requestRef = collections.requests().doc(`grn-${idempotencyKey}`);
    const financialYear = financialYearOf(header.receivedDate);

    return db.runTransaction(async (transaction) => {
      const replay = await transaction.get(requestRef);
      if (replay.exists) return { ...replay.data().result, replayed: true };
      const orderSnapshot = await transaction.get(orderRef);
      if (!orderSnapshot.exists) throw new PurchaseError('NOT_FOUND', 'Purchase order not found');
      const order = { id: orderRef.id, ...orderSnapshot.data() };
      if (!['Open', 'In Receipt'].includes(order.status)) throw new PurchaseError('LOCKED', `A ${order.status.toLowerCase()} order has nothing left to receive`);
      const numbering = await allocateDocumentNumber(db, transaction, 'GRN', financialYear);

      const problems = [];
      const priceInput = requested.map((line) => {
        const orderLine = order.lines.find((entry) => entry.lineNo === line.lineNo);
        if (!orderLine) throw new PurchaseError('VALIDATION', `Order line ${line.lineNo} does not exist`);
        const remaining = roundQuantity(orderLine.quantity - (orderLine.receivedQty || 0));
        if (line.quantity > remaining + QUANTITY_EPSILON) problems.push({ lineNo: line.lineNo, materialName: orderLine.materialName, requested: line.quantity, remaining });
        return { ...orderLine, poLineNo: orderLine.lineNo, quantity: line.quantity };
      });
      if (problems.length) throw new PurchaseError('OVER_RECEIPT', 'More than the open quantity was entered', problems);

      const priced = priceLines(priceInput, order.taxType);
      const lines = priced.lines.map((line, index) => ({ ...line, poLineNo: priceInput[index].poLineNo, lineNo: index + 1 }));

      const now = new Date().toISOString();
      const receipt = {
        id: receiptRef.id,
        grnNumber: numbering.documentNumber,
        financialYear,
        purchaseOrderId: order.id,
        poNumber: order.poNumber,
        supplierId: order.supplierId,
        supplier: order.supplier,
        taxType: order.taxType,
        paymentTermsDays: order.paymentTermsDays,
        ...header,
        lines,
        totals: priced.totals,
        status: 'Created',
        invoiceId: null,
        invoiceNumber: null,
        version: 1,
        history: [{ at: now, by: by(actor), action: 'Received into stock' }],
        createdAt: now, createdBy: by(actor), updatedAt: now, updatedBy: by(actor)
      };
      const orderLines = order.lines.map((line) => {
        const got = lines.find((entry) => entry.poLineNo === line.lineNo);
        return got ? { ...line, receivedQty: roundQuantity((line.receivedQty || 0) + got.quantity) } : line;
      });

      numbering.commit();
      transaction.set(receiptRef, receipt);
      transaction.set(orderRef, {
        ...order, lines: orderLines, status: derivePurchaseStatus(orderLines), version: order.version + 1,
        history: [...order.history, { at: now, by: by(actor), action: `Goods receipt ${receipt.grnNumber} created` }],
        updatedAt: now, updatedBy: by(actor)
      });
      lines.forEach((line) => {
        transaction.set(collections.ledger().doc(), this.ledgerRow({
          line, entryType: 'Credit', quantity: line.quantity, receipt, supplier: order.supplier, actor, note: `Goods received (${order.poNumber})`
        }));
      });
      transaction.set(requestRef, { result: receipt, timestamp: now });
      return receipt;
    });
  }

  async getById(id) {
    const snapshot = await collections.receipts().doc(String(id)).get();
    return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  }

  async list({ search = '', status = 'all', purchaseOrderId = '' } = {}) {
    const snapshot = await collections.receipts().get();
    const term = search.trim().toLowerCase();
    return snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((r) => !purchaseOrderId || r.purchaseOrderId === purchaseOrderId)
      .filter((r) => {
        if (status === 'all') return true;
        if (status === 'ToInvoice') return r.status === 'Created' && !r.invoiceId;
        if (status === 'Invoiced') return r.status === 'Created' && Boolean(r.invoiceId);
        return r.status === status;
      })
      .filter((r) => !term || [r.grnNumber, r.poNumber, r.supplierDcNumber, r.supplier?.name, r.supplier?.code].some((v) => String(v || '').toLowerCase().includes(term)))
      .map(({ lines, history, ...summary }) => ({ ...summary, lineCount: lines.length }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  // Quantities never change on a receipt (cancel and re-enter). Only the challan details and notes can change.
  async update(id, input, actor) {
    const receiptRef = collections.receipts().doc(String(id));
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(receiptRef);
      if (!snapshot.exists) throw new PurchaseError('NOT_FOUND', 'Goods receipt not found');
      const current = { id, ...snapshot.data() };
      if (current.status !== 'Created') throw new PurchaseError('LOCKED', 'A cancelled receipt cannot be changed');
      if (current.invoiceId) throw new PurchaseError('LOCKED', 'This receipt has been invoiced and can no longer be changed');
      if (Number(input.version) !== current.version) throw new PurchaseError('CONFLICT', 'This receipt was changed by someone else. Reload it and try again.');
      const header = PurchaseReceiptService.headerFields({ ...current, ...input });
      const now = new Date().toISOString();
      const updated = {
        ...current, ...header, version: current.version + 1,
        history: [...current.history, { at: now, by: by(actor), action: 'Changed' }], updatedAt: now, updatedBy: by(actor)
      };
      transaction.set(receiptRef, updated);
      return updated;
    });
  }

  // Cancelling returns the quantity to the order and takes it out of stock - if it is still in stock.
  async cancel(id, reason, actor) {
    if (!String(reason || '').trim()) throw new PurchaseError('VALIDATION', 'A cancellation reason is required');
    const receiptRef = collections.receipts().doc(String(id));
    return db.runTransaction(async (transaction) => {
      const receiptSnapshot = await transaction.get(receiptRef);
      if (!receiptSnapshot.exists) throw new PurchaseError('NOT_FOUND', 'Goods receipt not found');
      const receipt = { id, ...receiptSnapshot.data() };
      if (receipt.status !== 'Created') throw new PurchaseError('LOCKED', 'This receipt is already cancelled');
      if (receipt.invoiceId) throw new PurchaseError('LOCKED', 'This receipt has been invoiced. Cancel the invoice first.');

      const orderRef = collections.orders().doc(receipt.purchaseOrderId);
      const orderSnapshot = await transaction.get(orderRef);
      const order = { id: orderRef.id, ...orderSnapshot.data() };

      // The goods must still be in stock to take them out again
      const short = [];
      for (const line of receipt.lines) {
        const rows = await transaction.get(collections.ledger().where('materialCode', '==', line.materialCode));
        let balance = 0;
        rows.forEach((doc) => {
          const { entryType, quantity } = doc.data();
          balance += (entryType === 'Credit' ? 1 : entryType === 'Debit' ? -1 : 0) * (parseFloat(quantity) || 0);
        });
        if (line.quantity > balance + QUANTITY_EPSILON) short.push({ materialCode: line.materialCode, materialName: line.materialName, received: line.quantity, inStock: Math.max(0, roundQuantity(balance)) });
      }
      if (short.length) throw new PurchaseError('STOCK_USED', 'Part of this delivery has already been used, so the receipt cannot be cancelled', short);

      const now = new Date().toISOString();
      const orderLines = order.lines.map((line) => {
        const got = receipt.lines.find((entry) => entry.poLineNo === line.lineNo);
        return got ? { ...line, receivedQty: roundQuantity(Math.max(0, (line.receivedQty || 0) - got.quantity)) } : line;
      });
      transaction.set(receiptRef, {
        ...receipt, status: 'Cancelled', cancelReason: reason.trim(), cancelledAt: now, version: receipt.version + 1,
        history: [...receipt.history, { at: now, by: by(actor), action: 'Cancelled', note: reason.trim() }], updatedAt: now, updatedBy: by(actor)
      });
      transaction.set(orderRef, {
        ...order, lines: orderLines, status: order.status === 'Cancelled' ? order.status : derivePurchaseStatus(orderLines), version: order.version + 1,
        history: [...order.history, { at: now, by: by(actor), action: `Goods receipt ${receipt.grnNumber} cancelled`, note: reason.trim() }],
        updatedAt: now, updatedBy: by(actor)
      });
      receipt.lines.forEach((line) => {
        transaction.set(collections.ledger().doc(), this.ledgerRow({
          line, entryType: 'Debit', quantity: line.quantity, receipt, supplier: receipt.supplier, actor, note: 'Goods receipt cancelled'
        }));
      });
      return { ...receipt, status: 'Cancelled', cancelReason: reason.trim() };
    });
  }
}

module.exports = PurchaseReceiptService;
