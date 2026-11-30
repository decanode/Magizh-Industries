const { db } = require('../config/firebase');
const { BomError } = require('../utils/bomValidation');

const collections = {
  variants: () => db.collection('bom_variants'),
  products: () => db.collection('bom_products'),
  revisions: () => db.collection('bom_product_revisions'),
  counters: () => db.collection('bom_counters'),
  materials: () => db.collection('Master_material'),
  ledger: () => db.collection('Stock_Entry')
};

// Master data is small (hundreds of rows): one read gives a code -> row lookup for the whole request.
const loadMaterials = async () => {
  const snapshot = await collections.materials().get();
  const map = new Map();
  snapshot.forEach((doc) => {
    const data = doc.data();
    if (data.materialCode !== undefined && data.materialCode !== null) map.set(String(data.materialCode), { id: doc.id, ...data });
  });
  return map;
};

const actorName = (actor) => (actor && (actor.email || actor.userId)) || 'system';

const fail = (errors) => {
  const list = Array.isArray(errors) ? errors : [errors];
  return new BomError('VALIDATION', list.length === 1 ? list[0] : `${list.length} problems: ${list.join('; ')}`, undefined, list);
};

// variantId -> [{sycdCode, name}] over ACTIVE products only
const usageFromProducts = (productDocs) => {
  const usage = new Map();
  productDocs.forEach((doc) => {
    const product = doc.data();
    if (product.status !== 'active') return;
    (product.lines || []).forEach((line) => {
      if (!usage.has(line.variantId)) usage.set(line.variantId, []);
      usage.get(line.variantId).push({ sycdCode: product.sycdCode || doc.id, name: product.name || '' });
    });
  });
  return usage;
};

const sortNumeric = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

module.exports = { collections, loadMaterials, actorName, fail, usageFromProducts, sortNumeric };
