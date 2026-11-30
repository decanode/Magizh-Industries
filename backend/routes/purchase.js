// Purchase flow routes (admin only for now): orders -> goods receipts -> purchase invoices -> accounting documents.
const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth');
const adminOnly = require('../middleware/adminOnly');
const c = require('../controllers/purchase');

router.use(authenticate, adminOnly);

// Fixed paths come before /:id
router.get('/orders', c.listOrders);
router.post('/orders', c.createOrder);
router.get('/orders/materials', c.supplierMaterials);
router.get('/orders/:id', c.getOrder);
router.put('/orders/:id', c.updateOrder);
router.get('/orders/:id/pdf', c.getOrderPdf);
router.post('/orders/:id/cancel', c.cancelOrder);
router.post('/orders/:id/close-balance', c.closeOrderBalance);
router.post('/orders/:orderId/receipts', c.createReceipt);

router.get('/receipts', c.listReceipts);
router.get('/receipts/:id', c.getReceipt);
router.put('/receipts/:id', c.updateReceipt);
router.post('/receipts/:id/cancel', c.cancelReceipt);
router.post('/receipts/:receiptId/invoice', c.createInvoice);

router.get('/invoices', c.listInvoices);
router.get('/invoices/:id', c.getInvoice);
router.post('/invoices/:id/cancel', c.cancelInvoice);
router.post('/invoices/:invoiceId/accounting', c.createAccounting);

router.get('/accounting', c.listAccounting);
router.get('/accounting/:id', c.getAccounting);
router.post('/accounting/:id/cancel', c.cancelAccounting);

module.exports = router;
