const { db } = require('../config/firebase');
const { BomError } = require('../utils/bomValidation');
const { fail, actorName } = require('./BomCommon');
const SupplierPriceService = require('./SupplierPriceService');
const { KINDS, MAX_WRITES, buildTemplate, decodeUpload, parseRows, buildPlan } = require('../utils/priceUpload');

const COLLECTIONS = { supplier: 'supplier_material_info', customer: 'customer_material_prices' };
const PARTIES = { supplier: 'suppliers', customer: 'customers' };

const specOf = (kind) => {
  if (!KINDS[kind]) throw new BomError('VALIDATION', 'Unknown upload type', undefined, ['Unknown upload type']);
  return KINDS[kind];
};

// Excel upload of supplier or customer prices. Preview saves nothing. Commit re-reads the file, re-validates every row
// against the data as it is inside one transaction, and writes all rows or none.
class PriceUploadService {
  template(kind) {
    specOf(kind);
    return buildTemplate(kind);
  }

  async loadParties(kind) {
    const snapshot = await db.collection(PARTIES[kind]).get();
    return snapshot.docs.map((d) => ({ id: d.id, code: String(d.data().code || ''), name: String(d.data().name || '') }));
  }

  async loadMaterials() {
    const snapshot = await db.collection('Master_material').get();
    const map = new Map();
    snapshot.forEach((d) => { if (d.data().status === 'active') map.set(String(d.data().materialCode), { id: d.id, ...d.data() }); });
    return map;
  }

  summarize(kind, plan, rowCount) {
    return {
      valid: plan.errors.length === 0,
      errors: plan.errors,
      rowCount,
      items: plan.items.map(({ row, doc }) => ({
        row, party: `${doc.supplierNo || doc.customerNo} - ${doc.supplierName || doc.customerName}`, materialCode: doc.materialCode,
        partNo: doc.supplierMaterialNo ?? doc.customerMaterialNo ?? '', price: doc.price, discountPct: doc.discountPct,
        finalPrice: doc.finalPrice, validFrom: doc.validFrom, validTo: doc.validTo, preferred: Boolean(doc.preferred)
      }))
    };
  }

  async preview(kind, body) {
    specOf(kind);
    const rows = parseRows(decodeUpload(body), kind);
    const [parties, materials, existing] = await Promise.all([
      this.loadParties(kind), this.loadMaterials(),
      db.collection(COLLECTIONS[kind]).get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() })))
    ]);
    return this.summarize(kind, buildPlan(kind, rows, { parties, materials, existing }), rows.length);
  }

  async commit(kind, body, actor) {
    specOf(kind);
    const rows = parseRows(decodeUpload(body), kind);
    const [parties, materials] = await Promise.all([this.loadParties(kind), this.loadMaterials()]);
    const collection = db.collection(COLLECTIONS[kind]);

    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(collection);
      const existing = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      const plan = buildPlan(kind, rows, { parties, materials, existing });
      if (plan.errors.length) throw fail(plan.errors.map((e) => `Row ${e.row}: ${e.message}`));
      if (plan.items.length > MAX_WRITES) throw fail(`Too many rows to save at once (limit ${MAX_WRITES})`);

      const now = new Date().toISOString();
      const written = plan.items.map(({ doc }) => ({
        ref: collection.doc(), data: { ...doc, createdAt: now, createdBy: actorName(actor), updatedAt: now, updatedBy: actorName(actor) }
      }));
      written.forEach(({ ref, data }) => transaction.set(ref, data));

      if (kind === 'supplier') {
        const touched = new Set(written.map(({ data }) => data.materialCode));
        touched.forEach((code) => {
          const material = materials.get(code);
          if (!material) return;
          const all = [...existing.filter((r) => r.materialCode === code), ...written.filter(({ data }) => data.materialCode === code).map(({ ref, data }) => ({ id: ref.id, ...data }))];
          SupplierPriceService.syncMaterial(transaction, db.collection('Master_material').doc(material.id), all);
        });
      }
      return { created: written.length };
    });
  }
}

module.exports = PriceUploadService;
