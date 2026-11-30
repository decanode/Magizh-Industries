// Supplier price routes (admin only): supplier + raw material + price + validity + preferred.
const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth');
const adminOnly = require('../middleware/adminOnly');
const controller = require('../controllers/supplierPrice');

router.use(authenticate, adminOnly);
router.get('/', controller.list);
router.post('/', controller.create);
router.put('/:id', controller.update);
router.post('/:id/deactivate', controller.deactivate);

module.exports = router;
