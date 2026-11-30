// Supplier price endpoints (admin only). Business problems arrive as BomError and reuse the BOM error mapping.
const SupplierPriceService = require('../services/SupplierPriceService');
const { respondWithError } = require('./bom');

const service = new SupplierPriceService();
const actorOf = (req) => ({ email: req.user?.email, userId: req.user?.userId });
const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {});
const handler = (fallback, work) => async (req, res) => {
  try { await work(req, res); } catch (error) { respondWithError(res, error, fallback); }
};

exports.list = handler('Failed to load supplier prices', async (req, res) => {
  res.status(200).json({
    items: await service.list({
      supplierId: req.query.supplierId || undefined,
      materialCode: req.query.materialCode || undefined,
      includeInactive: req.query.includeInactive === 'true'
    })
  });
});
exports.create = handler('Failed to save the supplier price', async (req, res) => {
  res.status(201).json({ item: await service.create(bodyOf(req), actorOf(req)) });
});
exports.update = handler('Failed to save the supplier price', async (req, res) => {
  res.status(200).json({ item: await service.update(req.params.id, bodyOf(req), actorOf(req)) });
});
exports.deactivate = handler('Failed to deactivate the supplier price', async (req, res) => {
  res.status(200).json({ item: await service.deactivate(req.params.id, actorOf(req)) });
});
