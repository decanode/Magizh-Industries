// Purchase flow endpoints (admin only): orders -> goods receipts -> purchase invoices -> accounting documents.
const PurchaseOrderService = require('../services/PurchaseOrderService');
const PurchaseReceiptService = require('../services/PurchaseReceiptService');
const PurchaseInvoiceService = require('../services/PurchaseInvoiceService');
const AccountingService = require('../services/AccountingService');
const { PurchaseError } = require('../services/PurchaseCommon');
const { renderPurchaseOrder } = require('../utils/documentPdf');

const orders = new PurchaseOrderService();
const receipts = new PurchaseReceiptService();
const invoices = new PurchaseInvoiceService();
const accounting = new AccountingService();

const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 50;
const STATUS_CODES = {
  VALIDATION: 400, NOT_FOUND: 404, LOCKED: 409, CONFLICT: 409, OVER_RECEIPT: 409, STOCK_USED: 409, ALREADY_INVOICED: 409, ALREADY_POSTED: 409
};

const respondWithError = (res, error, fallback) => {
  if (error instanceof PurchaseError) {
    return res.status(STATUS_CODES[error.code] || 400).json({ message: error.message, code: error.code, details: error.details });
  }
  console.error(fallback, error);
  return res.status(500).json({ message: fallback });
};

const actorOf = (req) => ({ email: req.user?.email, firstName: req.user?.firstName });
const handler = (fallback, work) => async (req, res) => {
  try { await work(req, res); } catch (error) { respondWithError(res, error, fallback); }
};
const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {});
const keyOf = (req) => req.headers['x-idempotency-key'];

const paged = (req, all) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(req.query.pageSize, 10) || DEFAULT_PAGE_SIZE));
  const start = (page - 1) * pageSize;
  return { items: all.slice(start, start + pageSize), page, pageSize, total: all.length, totalPages: Math.max(1, Math.ceil(all.length / pageSize)) };
};
const found = (item, label) => {
  if (!item) throw new PurchaseError('NOT_FOUND', `${label} not found`);
  return item;
};

// --- purchase orders ---------------------------------------------------------------------------------------
exports.listOrders = handler('Failed to load purchase orders', async (req, res) => {
  res.status(200).json(paged(req, await orders.list({ search: req.query.search || '', status: req.query.status || 'all' })));
});
exports.supplierMaterials = handler('Failed to load the supplier materials', async (req, res) => {
  const supplier = await orders.resolveSupplier(req.query.supplierId);
  res.status(200).json({ items: await orders.supplierMaterials(supplier.id), supplierPaymentTermsDays: Number(supplier.paymentTermsDays) || 30, supplierState: supplier.state || '' });
});
exports.createOrder = handler('Failed to create the purchase order', async (req, res) => {
  const order = await orders.create(bodyOf(req), actorOf(req), keyOf(req));
  res.status(order.replayed ? 200 : 201).json({ item: order });
});
exports.getOrder = handler('Failed to load the purchase order', async (req, res) => {
  res.status(200).json({ item: found(await orders.getById(req.params.id), 'Purchase order') });
});
exports.updateOrder = handler('Failed to update the purchase order', async (req, res) => {
  res.status(200).json({ item: await orders.update(req.params.id, bodyOf(req), actorOf(req)) });
});
exports.cancelOrder = handler('Failed to cancel the purchase order', async (req, res) => {
  res.status(200).json({ item: await orders.cancel(req.params.id, bodyOf(req).reason, actorOf(req)) });
});
exports.closeOrderBalance = handler('Failed to close the open balance', async (req, res) => {
  res.status(200).json({ item: await orders.closeBalance(req.params.id, bodyOf(req).reason, actorOf(req)) });
});
exports.getOrderPdf = handler('Failed to create the purchase order PDF', async (req, res) => {
  const order = found(await orders.getById(req.params.id), 'Purchase order');
  const pdf = await renderPurchaseOrder(order);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${order.poNumber.replace(/\//g, '-')}.pdf"`, 'Cache-Control': 'no-store' });
  res.status(200).send(pdf);
});

// --- goods receipts ----------------------------------------------------------------------------------------
exports.createReceipt = handler('Failed to create the goods receipt', async (req, res) => {
  const receipt = await receipts.create(req.params.orderId, bodyOf(req), actorOf(req), keyOf(req));
  res.status(receipt.replayed ? 200 : 201).json({ item: receipt });
});
exports.listReceipts = handler('Failed to load goods receipts', async (req, res) => {
  res.status(200).json(paged(req, await receipts.list({ search: req.query.search || '', status: req.query.status || 'all', purchaseOrderId: req.query.purchaseOrderId || '' })));
});
exports.getReceipt = handler('Failed to load the goods receipt', async (req, res) => {
  res.status(200).json({ item: found(await receipts.getById(req.params.id), 'Goods receipt') });
});
exports.updateReceipt = handler('Failed to update the goods receipt', async (req, res) => {
  res.status(200).json({ item: await receipts.update(req.params.id, bodyOf(req), actorOf(req)) });
});
exports.cancelReceipt = handler('Failed to cancel the goods receipt', async (req, res) => {
  res.status(200).json({ item: await receipts.cancel(req.params.id, bodyOf(req).reason, actorOf(req)) });
});

// --- purchase invoices -------------------------------------------------------------------------------------
exports.createInvoice = handler('Failed to record the invoice', async (req, res) => {
  const invoice = await invoices.createFromReceipt(req.params.receiptId, bodyOf(req), actorOf(req), keyOf(req));
  res.status(invoice.replayed ? 200 : 201).json({ item: invoice });
});
exports.listInvoices = handler('Failed to load purchase invoices', async (req, res) => {
  res.status(200).json(paged(req, await invoices.list({ search: req.query.search || '', status: req.query.status || 'all' })));
});
exports.getInvoice = handler('Failed to load the purchase invoice', async (req, res) => {
  res.status(200).json({ item: found(await invoices.getById(req.params.id), 'Invoice') });
});
exports.cancelInvoice = handler('Failed to cancel the invoice', async (req, res) => {
  res.status(200).json({ item: await invoices.cancel(req.params.id, bodyOf(req).reason, actorOf(req)) });
});

// --- accounting documents ----------------------------------------------------------------------------------
exports.createAccounting = handler('Failed to post the accounting document', async (req, res) => {
  const doc = await accounting.createFromInvoice(req.params.invoiceId, bodyOf(req), actorOf(req), keyOf(req));
  res.status(doc.replayed ? 200 : 201).json({ item: doc });
});
exports.listAccounting = handler('Failed to load accounting documents', async (req, res) => {
  res.status(200).json(paged(req, await accounting.list({ search: req.query.search || '', status: req.query.status || 'all' })));
});
exports.getAccounting = handler('Failed to load the accounting document', async (req, res) => {
  res.status(200).json({ item: found(await accounting.getById(req.params.id), 'Accounting document') });
});
exports.cancelAccounting = handler('Failed to cancel the accounting document', async (req, res) => {
  res.status(200).json({ item: await accounting.cancel(req.params.id, bodyOf(req).reason, actorOf(req)) });
});
