// Shared bits of the purchase flow: purchase order -> goods receipt -> purchase invoice -> accounting document.
const { db } = require('../config/firebase');

const PURCHASE_FLOW = 'BOM'; // only raw materials are bought
const QUANTITY_EPSILON = 1e-9;
const roundQuantity = (value) => Math.round(value * 1000) / 1000;

class PurchaseError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const by = (actor) => (actor && actor.email) || 'system';

const collections = {
  orders: () => db.collection('purchase_orders'),
  receipts: () => db.collection('purchase_receipts'),
  invoices: () => db.collection('purchase_invoices'),
  accounting: () => db.collection('accounting_documents'),
  suppliers: () => db.collection('suppliers'),
  materials: () => db.collection('Master_material'),
  ledger: () => db.collection('Stock_Entry'),
  requests: () => db.collection('Request_tracking'),
  supplierPrices: () => db.collection('supplier_material_info')
};

const isIsoDate = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text || '') && !Number.isNaN(new Date(`${text}T00:00:00Z`).getTime());

const addDays = (isoDate, days) => {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const requireKey = (key) => {
  if (!key) throw new PurchaseError('VALIDATION', 'Missing idempotency key. Please refresh and try again.');
};

// The supplier as printed on documents, copied from the supplier master at the time
const supplierSnapshot = (supplier) => ({
  code: supplier.code,
  name: supplier.name,
  gstin: supplier.gstin || '',
  email: supplier.email || '',
  phone: supplier.phone || '',
  contactPerson: supplier.contactPerson || '',
  address: supplier.address || '',
  city: supplier.city || '',
  state: supplier.state || '',
  pincode: supplier.pincode || ''
});

module.exports = {
  PURCHASE_FLOW, QUANTITY_EPSILON, roundQuantity, PurchaseError, by, collections, isIsoDate, addDays, requireKey, supplierSnapshot
};
