// Customer prices, relationship views and price uploads (admin only).
const express = require('express');
const authenticate = require('../middleware/auth');
const adminOnly = require('../middleware/adminOnly');
const controller = require('../controllers/pricing');

const customerPriceRoutes = express.Router();
customerPriceRoutes.use(authenticate, adminOnly);
customerPriceRoutes.get('/', controller.listCustomerPrices);
customerPriceRoutes.post('/', controller.createCustomerPrice);
customerPriceRoutes.put('/:id', controller.updateCustomerPrice);
customerPriceRoutes.post('/:id/deactivate', controller.deactivateCustomerPrice);

const relationshipRoutes = express.Router();
relationshipRoutes.use(authenticate, adminOnly);
relationshipRoutes.get('/', controller.getRelationships);

// kind = supplier | customer
const priceUploadRoutes = express.Router();
priceUploadRoutes.use(authenticate, adminOnly);
priceUploadRoutes.get('/:kind/template', controller.downloadTemplate);
priceUploadRoutes.post('/:kind/preview', controller.previewUpload);
priceUploadRoutes.post('/:kind/commit', controller.commitUpload);

module.exports = { customerPriceRoutes, relationshipRoutes, priceUploadRoutes };
