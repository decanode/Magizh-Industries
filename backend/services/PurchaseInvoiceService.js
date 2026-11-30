const { db } = require('../config/firebase');
const { financialYearOf, todayIst, allocateDocumentNumber } = require('../utils/documentNumber');
const { priceLines } = require('../utils/salesOrderPricing');
const { derivePurchaseStatus } = require('../utils/purchaseStatus');
const { roundQuantity, PurchaseError, by, collections, isIsoDate, addDays, requireKey } = require('./PurchaseCommon');

// Purchase invoices: the supplier's invoice recorded against one goods receipt. Quantities come from the receipt; the
// unit price can be corrected to what the supplier actually billed. Once recorded it never changes: a wrong one is
// cancelled (its number stays on record) and a new one is entered.
class PurchaseInvoiceService {
  static decorate(invoice) {
    const today = todayIst();
    const open = ['Issued', 'Accounted'].includes(invoice.status);
    const overdue = open && !invoice.paidAt && invoice.dueDate < today;
    const daysOverdue = overdue ? Math.round((new Date(`${today}T00:00:00Z`) - new Date(`${invoice.dueDate}T00:00:00Z`)) / 86400000) : 0;
    return { ...invoice, overdue, daysOverdue };
  }

  async createFromReceipt(receiptId, input, actor, idempotencyKey) {
    requireKey(idempotencyKey);
    const supplierInvoiceNumber = String(input.supplierInvoiceNumber || '').trim().slice(0, 40);
    if (!supplierInvoiceNumber) throw new PurchaseError('VALIDATION', "Enter the supplier's invoice number");
    const today = todayIst();
    const supplierInvoiceDate = isIsoDate(input.supplierInvoiceDate) ? input.supplierInvoiceDate : today;
    if (supplierInvoiceDate > today) throw new PurchaseError('VALIDATION', 'The invoice date cannot be in the future');
    const termsInput = input.paymentTermsDays;
    if (termsInput !== undefined && termsInput !== '' && !(Number.isInteger(Number(termsInput)) && Number(termsInput) >= 0 && Number(termsInput) <= 120)) {
      throw new PurchaseError('VALIDATION', 'Payment terms must be a whole number of days between 0 and 120');
    }

    const receiptRef = collections.receipts().doc(String(receiptId));
    const preview = await receiptRef.get();
    if (!preview.exists) throw new PurchaseError('NOT_FOUND', 'Goods receipt not found');
    const sameSupplier = await collections.invoices().where('supplierId', '==', preview.data().supplierId).get();
    if (sameSupplier.docs.some((d) => d.data().status !== 'Cancelled' && d.data().supplierInvoiceNumber.toLowerCase() === supplierInvoiceNumber.toLowerCase())) {
      throw new PurchaseError('VALIDATION', `Invoice ${supplierInvoiceNumber} from this supplier has already been recorded`);
    }

    const invoiceRef = collections.invoices().doc();
    const requestRef = collections.requests().doc(`pinv-${idempotencyKey}`);
    const financialYear = financialYearOf(supplierInvoiceDate);

    return db.runTransaction(async (transaction) => {
      const replay = await transaction.get(requestRef);
      if (replay.exists) return { ...replay.data().result, replayed: true };
      const receiptSnapshot = await transaction.get(receiptRef);
      if (!receiptSnapshot.exists) throw new PurchaseError('NOT_FOUND', 'Goods receipt not found');
      const receipt = { id: receiptRef.id, ...receiptSnapshot.data() };
      const orderRef = collections.orders().doc(receipt.purchaseOrderId);
      const orderSnapshot = await transaction.get(orderRef);
      const order = { id: orderRef.id, ...orderSnapshot.data() };
      const numbering = await allocateDocumentNumber(db, transaction, 'PI', financialYear);

      if (receipt.status !== 'Created') throw new PurchaseError('LOCKED', 'A cancelled receipt cannot be invoiced');
      if (receipt.invoiceId) throw new PurchaseError('ALREADY_INVOICED', `This receipt already has invoice ${receipt.invoiceNumber}`);

      // The supplier's billed price may differ from the order's: it can be corrected per line
      const overrides = Object.fromEntries((Array.isArray(input.lines) ? input.lines : []).map((entry) => [Number(entry.poLineNo), entry]));
      const repriced = receipt.lines.map((line) => {
        const override = overrides[line.poLineNo];
        if (!override || override.unitPrice === undefined || override.unitPrice === '') return line;
        const unitPrice = Number(override.unitPrice);
        if (!(unitPrice >= 0) || Math.round(unitPrice * 100) / 100 !== unitPrice) {
          throw new PurchaseError('VALIDATION', `${line.materialName}: price must be a valid amount`);
        }
        return { ...line, unitPrice };
      });
      const priced = priceLines(repriced, receipt.taxType);
      const lines = priced.lines.map((line, index) => ({ ...line, poLineNo: receipt.lines[index].poLineNo }));

      const paymentTermsDays = termsInput === undefined || termsInput === '' ? receipt.paymentTermsDays : Number(termsInput);
      const now = new Date().toISOString();
      const invoice = {
        id: invoiceRef.id,
        invoiceNumber: numbering.documentNumber,
        financialYear,
        supplierInvoiceNumber,
        supplierInvoiceDate,
        paymentTermsDays,
        dueDate: addDays(supplierInvoiceDate, paymentTermsDays),
        status: 'Issued',
        receiptId: receipt.id,
        grnNumber: receipt.grnNumber,
        supplierDcNumber: receipt.supplierDcNumber,
        purchaseOrderId: receipt.purchaseOrderId,
        poNumber: receipt.poNumber,
        supplierId: receipt.supplierId,
        supplier: receipt.supplier,
        taxType: receipt.taxType,
        lines,
        totals: priced.totals,
        accountingDocId: null,
        accountingNumber: null,
        paidAt: null,
        version: 1,
        history: [{ at: now, by: by(actor), action: 'Recorded' }],
        createdAt: now, createdBy: by(actor), updatedAt: now, updatedBy: by(actor)
      };
      const orderLines = order.lines.map((line) => {
        const billed = lines.find((entry) => entry.poLineNo === line.lineNo);
        return billed ? { ...line, invoicedQty: roundQuantity((line.invoicedQty || 0) + billed.quantity) } : line;
      });

      numbering.commit();
      transaction.set(invoiceRef, invoice);
      transaction.set(receiptRef, {
        ...receipt, invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, version: receipt.version + 1,
        history: [...receipt.history, { at: now, by: by(actor), action: `Invoice ${invoice.invoiceNumber} recorded` }], updatedAt: now, updatedBy: by(actor)
      });
      transaction.set(orderRef, {
        ...order, lines: orderLines, status: derivePurchaseStatus(orderLines), version: order.version + 1,
        history: [...order.history, { at: now, by: by(actor), action: `Invoice ${invoice.invoiceNumber} recorded for ${receipt.grnNumber}` }],
        updatedAt: now, updatedBy: by(actor)
      });
      transaction.set(requestRef, { result: invoice, timestamp: now });
      return invoice;
    });
  }

  async getById(id) {
    const snapshot = await collections.invoices().doc(String(id)).get();
    return snapshot.exists ? PurchaseInvoiceService.decorate({ id: snapshot.id, ...snapshot.data() }) : null;
  }

  async list({ search = '', status = 'all' } = {}) {
    const snapshot = await collections.invoices().get();
    const term = search.trim().toLowerCase();
    return snapshot.docs
      .map((doc) => PurchaseInvoiceService.decorate({ id: doc.id, ...doc.data() }))
      .filter((invoice) => {
        if (status === 'all') return true;
        if (status === 'ToAccount') return invoice.status === 'Issued';
        if (status === 'Overdue') return invoice.overdue;
        return invoice.status === status;
      })
      .filter((invoice) => !term || [invoice.invoiceNumber, invoice.supplierInvoiceNumber, invoice.poNumber, invoice.grnNumber, invoice.supplier?.name, invoice.supplier?.code]
        .some((v) => String(v || '').toLowerCase().includes(term)))
      .map(({ lines, history, ...summary }) => ({ ...summary, lineCount: lines.length }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  // Frees the receipt so a corrected invoice can be recorded. An invoice with an accounting document must have that
  // document cancelled first.
  async cancel(id, reason, actor) {
    if (!String(reason || '').trim()) throw new PurchaseError('VALIDATION', 'A cancellation reason is required');
    const invoiceRef = collections.invoices().doc(String(id));
    return db.runTransaction(async (transaction) => {
      const invoiceSnapshot = await transaction.get(invoiceRef);
      if (!invoiceSnapshot.exists) throw new PurchaseError('NOT_FOUND', 'Invoice not found');
      const invoice = { id, ...invoiceSnapshot.data() };
      if (invoice.status === 'Cancelled') throw new PurchaseError('LOCKED', 'This invoice is already cancelled');
      if (invoice.accountingDocId) throw new PurchaseError('LOCKED', `Accounting document ${invoice.accountingNumber} exists. Cancel it first.`);

      const receiptRef = collections.receipts().doc(invoice.receiptId);
      const orderRef = collections.orders().doc(invoice.purchaseOrderId);
      const [receiptSnapshot, orderSnapshot] = await Promise.all([transaction.get(receiptRef), transaction.get(orderRef)]);
      const receipt = { id: receiptRef.id, ...receiptSnapshot.data() };
      const order = { id: orderRef.id, ...orderSnapshot.data() };

      const now = new Date().toISOString();
      const orderLines = order.lines.map((line) => {
        const billed = invoice.lines.find((entry) => entry.poLineNo === line.lineNo);
        return billed ? { ...line, invoicedQty: roundQuantity(Math.max(0, (line.invoicedQty || 0) - billed.quantity)) } : line;
      });
      transaction.set(invoiceRef, {
        ...invoice, status: 'Cancelled', cancelReason: reason.trim(), cancelledAt: now, version: invoice.version + 1,
        history: [...invoice.history, { at: now, by: by(actor), action: 'Cancelled', note: reason.trim() }], updatedAt: now, updatedBy: by(actor)
      });
      transaction.set(receiptRef, {
        ...receipt, invoiceId: null, invoiceNumber: null, version: receipt.version + 1,
        history: [...receipt.history, { at: now, by: by(actor), action: `Invoice ${invoice.invoiceNumber} cancelled`, note: reason.trim() }],
        updatedAt: now, updatedBy: by(actor)
      });
      transaction.set(orderRef, {
        ...order, lines: orderLines, status: order.status === 'Cancelled' ? order.status : derivePurchaseStatus(orderLines), version: order.version + 1,
        history: [...order.history, { at: now, by: by(actor), action: `Invoice ${invoice.invoiceNumber} cancelled`, note: reason.trim() }],
        updatedAt: now, updatedBy: by(actor)
      });
      return { ...invoice, status: 'Cancelled', cancelReason: reason.trim() };
    });
  }
}

module.exports = PurchaseInvoiceService;
