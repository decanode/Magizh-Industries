// BOM routes (admin only). SYCD -> EC variant -> raw materials. See docs/bom-contract.md.
const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth');
const adminOnly = require('../middleware/adminOnly');
const controller = require('../controllers/bom');
const upload = require('../controllers/bomUpload');

router.use(authenticate, adminOnly);

router.get('/products', controller.listProducts);
router.post('/products', controller.createProduct);
router.get('/products/:sycdCode', controller.getProduct);
router.put('/products/:sycdCode', controller.updateProduct);
router.post('/products/:sycdCode/archive', controller.archiveProduct);
router.get('/products/:sycdCode/revisions', controller.productRevisions);

router.get('/variants', controller.listVariants);
// Fixed path before /:variantId
router.post('/variants/match', controller.matchVariants);
router.post('/variants', controller.createVariant);
router.get('/variants/:variantId', controller.getVariant);
router.put('/variants/:variantId', controller.updateVariant);
router.post('/variants/:variantId/clone', controller.cloneVariant);
router.post('/variants/:variantId/archive', controller.archiveVariant);

router.post('/tracker/summary', controller.trackerSummary);
router.get('/tracker/:sycdCode', controller.getTracker);

router.get('/upload/template', upload.downloadTemplate);
router.post('/upload/preview', upload.previewUpload);
router.post('/upload/commit', upload.commitUpload);

module.exports = router;
