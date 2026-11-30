const { db } = require('../config/firebase');
const { loadMaterials } = require('./BomCommon');
const { currentBest, todayIso } = require('../utils/supplierPrice');
const { bestPerPair, unitCostOf } = require('../utils/relationships');
const { round } = require('../utils/customerPrice');

const readAll = async (name) => (await db.collection(name).get()).docs.map((d) => ({ id: d.id, ...d.data() }));

// Read-only: who supplies which raw material and who buys which Final Material, each with the price that applies
// (today's, else the next, else the last), plus the material cost and margin of a Final Material.
class RelationshipService {
  async get() {
    const today = todayIso();
    const [supplierRecords, customerRecords, materials, variants] = await Promise.all([
      readAll('supplier_material_info'), readAll('customer_material_prices'), loadMaterials(), readAll('bom_variants')
    ]);

    // today's raw material price: preferred supplier, else cheapest current
    const bySupplierMaterial = new Map();
    supplierRecords.forEach((r) => {
      if (!bySupplierMaterial.has(r.materialCode)) bySupplierMaterial.set(r.materialCode, []);
      bySupplierMaterial.get(r.materialCode).push(r);
    });
    const priceByMaterial = new Map();
    bySupplierMaterial.forEach((list, code) => {
      const pick = currentBest(list, today);
      if (pick) priceByMaterial.set(code, pick.price);
    });

    const costByEc = new Map();
    variants
      .filter((v) => v.status === 'active')
      .sort((a, b) => (b.variantNo || 0) - (a.variantNo || 0)) // newest BOM first: the cost always uses the most recent version
      .forEach((v) => { if (!costByEc.has(v.ecCode)) costByEc.set(v.ecCode, unitCostOf(v.lines, priceByMaterial)); });

    const nameOf = (code) => materials.get(String(code))?.materialName || '';
    const supplierMaterials = bestPerPair(supplierRecords, (r) => `${r.supplierId}|${r.materialCode}`, today)
      .map((r) => ({ ...r, materialName: nameOf(r.materialCode), unit: materials.get(String(r.materialCode))?.unit || '' }));

    const customerMaterials = bestPerPair(customerRecords, (r) => `${r.customerId}|${r.materialCode}`, today).map((r) => {
      const cost = costByEc.get(r.materialCode) || { cost: null, complete: false };
      const canMargin = r.status === 'current' && cost.cost !== null && cost.complete;
      return {
        ...r, materialName: nameOf(r.materialCode), unit: materials.get(String(r.materialCode))?.unit || '',
        materialCost: cost.cost, costComplete: cost.complete,
        marginAmount: canMargin ? round(r.finalPrice - cost.cost, 4) : null,
        marginPct: canMargin && r.finalPrice > 0 ? round(((r.finalPrice - cost.cost) / r.finalPrice) * 100, 2) : null
      };
    });

    return { supplierMaterials, customerMaterials };
  }
}

module.exports = RelationshipService;
