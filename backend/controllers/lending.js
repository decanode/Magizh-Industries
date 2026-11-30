// Returnable (lending) delivery note endpoints (admin only).
const LendingService = require('../services/LendingService');
const { PurchaseError } = require('../services/PurchaseCommon');
const { renderLendingNote } = require('../utils/documentPdf');

const service = new LendingService();
const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 50;
const STATUS_CODES = { VALIDATION: 400, NOT_FOUND: 404, LOCKED: 409, CONFLICT: 409, INSUFFICIENT_STOCK: 409, OVER_RETURN: 409 };

const respondWithError = (res, error, fallback) => {
  if (error instanceof PurchaseError) {
    return res.status(STATUS_CODES[error.code] || 400).json({ message: error.message, code: error.code, details: error.details });
  }
  console.error(fallback, error);
  return res.status(500).json({ message: fallback });
};
const actorOf = (req) => ({ email: req.user?.email, firstName: req.user?.firstName });
const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {});
const handler = (fallback, work) => async (req, res) => {
  try { await work(req, res); } catch (error) { respondWithError(res, error, fallback); }
};
const found = (item) => {
  if (!item) throw new PurchaseError('NOT_FOUND', 'Delivery note not found');
  return item;
};

exports.list = handler('Failed to load delivery notes', async (req, res) => {
  const all = await service.list({ search: req.query.search || '', status: req.query.status || 'all' });
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(req.query.pageSize, 10) || DEFAULT_PAGE_SIZE));
  const start = (page - 1) * pageSize;
  res.status(200).json({ items: all.slice(start, start + pageSize), page, pageSize, total: all.length, totalPages: Math.max(1, Math.ceil(all.length / pageSize)) });
});
exports.materials = handler('Failed to load materials', async (req, res) => {
  res.status(200).json({ items: await service.lendableMaterials() });
});
exports.outstanding = handler('Failed to load outstanding items', async (req, res) => {
  res.status(200).json({ items: await service.outstanding() });
});
exports.create = handler('Failed to create the delivery note', async (req, res) => {
  const note = await service.create(bodyOf(req), actorOf(req), req.headers['x-idempotency-key']);
  res.status(note.replayed ? 200 : 201).json({ item: note });
});
exports.get = handler('Failed to load the delivery note', async (req, res) => {
  res.status(200).json({ item: found(await service.getById(req.params.id)) });
});
exports.recordReturn = handler('Failed to record the return', async (req, res) => {
  res.status(200).json({ item: await service.recordReturn(req.params.id, bodyOf(req), actorOf(req)) });
});
exports.settle = handler('Failed to settle the balance', async (req, res) => {
  res.status(200).json({ item: await service.settle(req.params.id, bodyOf(req).reason, actorOf(req)) });
});
exports.cancel = handler('Failed to cancel the delivery note', async (req, res) => {
  res.status(200).json({ item: await service.cancel(req.params.id, bodyOf(req).reason, actorOf(req)) });
});
exports.pdf = handler('Failed to create the delivery note PDF', async (req, res) => {
  const note = found(await service.getById(req.params.id));
  const pdf = await renderLendingNote(note);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${note.lnNumber.replace(/\//g, '-')}.pdf"`, 'Cache-Control': 'no-store' });
  res.status(200).send(pdf);
});
