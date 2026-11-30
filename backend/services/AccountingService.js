const { db } = require('../config/firebase');
const { financialYearOf, todayIst, allocateDocumentNumber } = require('../utils/documentNumber');
const { derivePurchaseStatus } = require('../utils/purchaseStatus');
const { toPaise } = require('../utils/salesOrderPricing');
const { roundQuantity, PurchaseError, by, collections, isIsoDate, requireKey } = require('./PurchaseCommon');

// Starting chart of accounts for purchases. Replace with the real account codes during fine tuning.
const ACCOUNTS = {
  purchases: { code: '5100', name: 'Purchases - Raw Materials' },
  inputCgst: { code: '1410', name: 'Input CGST' },
  inputSgst: { code: '1411', name: 'Input SGST' },
  inputIgst: { code: '1412', name: 'Input IGST' },
  payable: { code: '2100', name: 'Accounts Payable' }
};

// The journal entry for a purchase invoice: Dr Purchases and Input GST, Cr Accounts Payable (the supplier). Built here
// from the invoice's own figures and always balanced to the paisa.
const buildEntries = (invoice) => {
  const entries = [];
  const debit = (account, amount, narration) => { if (toPaise(amount) > 0) entries.push({ ...account, side: 'Dr', amount, narration }); };
  debit(ACCOUNTS.purchases, invoice.totals.subtotal, 'Raw material purchases (taxable value)');
  debit(ACCOUNTS.inputCgst, invoice.totals.cgst, 'Input CGST credit');
  debit(ACCOUNTS.inputSgst, invoice.totals.sgst, 'Input SGST credit');
  debit(ACCOUNTS.inputIgst, invoice.totals.igst, 'Input IGST credit');
  entries.push({
    ...ACCOUNTS.payable, name: `${ACCOUNTS.payable.name} - ${invoice.supplier.name}`, side: 'Cr', amount: invoice.totals.grandTotal,
    narration: `Supplier invoice ${invoice.supplierInvoiceNumber}`
  });
  const dr = entries.filter((e) => e.side === 'Dr').reduce((sum, e) => sum + toPaise(e.amount), 0);
  const cr = entries.filter((e) => e.side === 'Cr').reduce((sum, e) => sum + toPaise(e.amount), 0);
  if (dr !== cr) throw new PurchaseError('VALIDATION', 'The accounting entry does not balance. Check the invoice totals.');
  return { entries, totals: { debit: dr / 100, credit: cr / 100 } };
};

// Accounting documents: one journal entry per purchase invoice. Posting completes the invoice and, when every line of
// the order is accounted, completes the order. Cancelling reverses it (the number stays on record).
class AccountingService {
  async createFromInvoice(invoiceId, input, actor, idempotencyKey) {
    requireKey(idempotencyKey);
    const today = todayIst();
    const postingDate = isIsoDate(input.postingDate) ? input.postingDate : today;
    if (postingDate > today) throw new PurchaseError('VALIDATION', 'The posting date cannot be in the future');

    const invoiceRef = collections.invoices().doc(String(invoiceId));
    const docRef = collections.accounting().doc();
    const requestRef = collections.requests().doc(`acc-${idempotencyKey}`);
    const financialYear = financialYearOf(postingDate);

    return db.runTransaction(async (transaction) => {
      const replay = await transaction.get(requestRef);
      if (replay.exists) return { ...replay.data().result, replayed: true };
      const invoiceSnapshot = await transaction.get(invoiceRef);
      if (!invoiceSnapshot.exists) throw new PurchaseError('NOT_FOUND', 'Invoice not found');
      const invoice = { id: invoiceRef.id, ...invoiceSnapshot.data() };
      const orderRef = collections.orders().doc(invoice.purchaseOrderId);
      const orderSnapshot = await transaction.get(orderRef);
      const order = { id: orderRef.id, ...orderSnapshot.data() };
      const numbering = await allocateDocumentNumber(db, transaction, 'AD', financialYear);

      if (invoice.status === 'Cancelled') throw new PurchaseError('LOCKED', 'A cancelled invoice cannot be posted');
      if (invoice.accountingDocId) throw new PurchaseError('ALREADY_POSTED', `This invoice already has accounting document ${invoice.accountingNumber}`);
      if (postingDate < invoice.supplierInvoiceDate) throw new PurchaseError('VALIDATION', 'The posting date cannot be before the supplier invoice date');

      const { entries, totals } = buildEntries(invoice);
      const now = new Date().toISOString();
      const accounting = {
        id: docRef.id,
        adNumber: numbering.documentNumber,
        financialYear,
        postingDate,
        status: 'Posted',
        documentType: 'Purchase invoice',
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        supplierInvoiceNumber: invoice.supplierInvoiceNumber,
        purchaseOrderId: invoice.purchaseOrderId,
        poNumber: invoice.poNumber,
        grnNumber: invoice.grnNumber,
        supplierId: invoice.supplierId,
        supplier: invoice.supplier,
        entries,
        totals,
        version: 1,
        history: [{ at: now, by: by(actor), action: 'Posted' }],
        createdAt: now, createdBy: by(actor), updatedAt: now, updatedBy: by(actor)
      };
      const orderLines = order.lines.map((line) => {
        const posted = invoice.lines.find((entry) => entry.poLineNo === line.lineNo);
        return posted ? { ...line, accountedQty: roundQuantity((line.accountedQty || 0) + posted.quantity) } : line;
      });

      numbering.commit();
      transaction.set(docRef, accounting);
      transaction.set(invoiceRef, {
        ...invoice, status: 'Accounted', accountingDocId: accounting.id, accountingNumber: accounting.adNumber, version: invoice.version + 1,
        history: [...invoice.history, { at: now, by: by(actor), action: `Accounting document ${accounting.adNumber} posted` }], updatedAt: now, updatedBy: by(actor)
      });
      transaction.set(orderRef, {
        ...order, lines: orderLines, status: order.status === 'Cancelled' ? order.status : derivePurchaseStatus(orderLines), version: order.version + 1,
        history: [...order.history, { at: now, by: by(actor), action: `Accounting document ${accounting.adNumber} posted` }], updatedAt: now, updatedBy: by(actor)
      });
      transaction.set(requestRef, { result: accounting, timestamp: now });
      return accounting;
    });
  }

  async getById(id) {
    const snapshot = await collections.accounting().doc(String(id)).get();
    return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  }

  async list({ search = '', status = 'all' } = {}) {
    const snapshot = await collections.accounting().get();
    const term = search.trim().toLowerCase();
    return snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((d) => status === 'all' || d.status === status)
      .filter((d) => !term || [d.adNumber, d.invoiceNumber, d.supplierInvoiceNumber, d.poNumber, d.supplier?.name].some((v) => String(v || '').toLowerCase().includes(term)))
      .map(({ entries, history, ...summary }) => ({ ...summary, entryCount: entries.length }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async cancel(id, reason, actor) {
    if (!String(reason || '').trim()) throw new PurchaseError('VALIDATION', 'A cancellation reason is required');
    const docRef = collections.accounting().doc(String(id));
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(docRef);
      if (!snapshot.exists) throw new PurchaseError('NOT_FOUND', 'Accounting document not found');
      const accounting = { id, ...snapshot.data() };
      if (accounting.status !== 'Posted') throw new PurchaseError('LOCKED', 'This accounting document is already cancelled');

      const invoiceRef = collections.invoices().doc(accounting.invoiceId);
      const orderRef = collections.orders().doc(accounting.purchaseOrderId);
      const [invoiceSnapshot, orderSnapshot] = await Promise.all([transaction.get(invoiceRef), transaction.get(orderRef)]);
      const invoice = { id: invoiceRef.id, ...invoiceSnapshot.data() };
      const order = { id: orderRef.id, ...orderSnapshot.data() };

      const now = new Date().toISOString();
      const orderLines = order.lines.map((line) => {
        const posted = invoice.lines.find((entry) => entry.poLineNo === line.lineNo);
        return posted ? { ...line, accountedQty: roundQuantity(Math.max(0, (line.accountedQty || 0) - posted.quantity)) } : line;
      });
      transaction.set(docRef, {
        ...accounting, status: 'Cancelled', cancelReason: reason.trim(), cancelledAt: now, version: accounting.version + 1,
        history: [...accounting.history, { at: now, by: by(actor), action: 'Cancelled', note: reason.trim() }], updatedAt: now, updatedBy: by(actor)
      });
      transaction.set(invoiceRef, {
        ...invoice, status: invoice.status === 'Cancelled' ? invoice.status : 'Issued', accountingDocId: null, accountingNumber: null, version: invoice.version + 1,
        history: [...invoice.history, { at: now, by: by(actor), action: `Accounting document ${accounting.adNumber} cancelled`, note: reason.trim() }],
        updatedAt: now, updatedBy: by(actor)
      });
      transaction.set(orderRef, {
        ...order, lines: orderLines, status: order.status === 'Cancelled' ? order.status : derivePurchaseStatus(orderLines), version: order.version + 1,
        history: [...order.history, { at: now, by: by(actor), action: `Accounting document ${accounting.adNumber} cancelled`, note: reason.trim() }],
        updatedAt: now, updatedBy: by(actor)
      });
      return { ...accounting, status: 'Cancelled', cancelReason: reason.trim() };
    });
  }
}

module.exports = AccountingService;
module.exports.buildEntries = buildEntries;
