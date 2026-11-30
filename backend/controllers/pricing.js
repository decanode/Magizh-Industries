// Customer price, relationship and price-upload endpoints (admin only). Business problems arrive as BomError.
const CustomerPriceService = require('../services/CustomerPriceService');
const RelationshipService = require('../services/RelationshipService');
const PriceUploadService = require('../services/PriceUploadService');
const { respondWithError } = require('./bom');

const customerPrices = new CustomerPriceService();
const relationships = new RelationshipService();
const uploads = new PriceUploadService();
const actorOf = (req) => ({ email: req.user?.email, userId: req.user?.userId });
const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {});
const handler = (fallback, work) => async (req, res) => {
  try { await work(req, res); } catch (error) { respondWithError(res, error, fallback); }
};

exports.listCustomerPrices = handler('Failed to load customer prices', async (req, res) => {
  res.status(200).json({
    items: await customerPrices.list({
      customerId: req.query.customerId || undefined,
      materialCode: req.query.materialCode || undefined,
      includeInactive: req.query.includeInactive === 'true'
    })
  });
});
exports.createCustomerPrice = handler('Failed to save the customer price', async (req, res) => {
  res.status(201).json({ item: await customerPrices.create(bodyOf(req), actorOf(req)) });
});
exports.updateCustomerPrice = handler('Failed to save the customer price', async (req, res) => {
  res.status(200).json({ item: await customerPrices.update(req.params.id, bodyOf(req), actorOf(req)) });
});
exports.deactivateCustomerPrice = handler('Failed to deactivate the customer price', async (req, res) => {
  res.status(200).json({ item: await customerPrices.deactivate(req.params.id, actorOf(req)) });
});

exports.getRelationships = handler('Failed to load relationships', async (req, res) => {
  res.status(200).json(await relationships.get());
});

exports.downloadTemplate = handler('Failed to build the template', async (req, res) => {
  const buffer = uploads.template(req.params.kind);
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${req.params.kind}-prices-template.xlsx"`,
    'Content-Length': buffer.length
  });
  res.status(200).send(buffer);
});
exports.previewUpload = handler('Failed to read the upload', async (req, res) => {
  res.status(200).json(await uploads.preview(req.params.kind, bodyOf(req)));
});
exports.commitUpload = handler('Failed to save the upload', async (req, res) => {
  res.status(200).json(await uploads.commit(req.params.kind, bodyOf(req), actorOf(req)));
});
