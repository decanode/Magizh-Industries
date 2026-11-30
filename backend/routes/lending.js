// Returnable (lending) delivery notes (admin only): issue, return, settle, cancel.
const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth');
const adminOnly = require('../middleware/adminOnly');
const c = require('../controllers/lending');

router.use(authenticate, adminOnly);

// Fixed paths come before /:id
router.get('/', c.list);
router.post('/', c.create);
router.get('/materials', c.materials);
router.get('/outstanding', c.outstanding);
router.get('/:id', c.get);
router.get('/:id/pdf', c.pdf);
router.post('/:id/return', c.recordReturn);
router.post('/:id/settle', c.settle);
router.post('/:id/cancel', c.cancel);

module.exports = router;
