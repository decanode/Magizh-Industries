const { BomError, normalizeSycdCode } = require('../utils/bomValidation');
const { calculate, round3 } = require('../utils/bomCalc'); // clamps to >= 0
const { collections, loadMaterials, fail } = require('./BomCommon');
const BomStockService = require('./BomStockService');
const SupplierPriceService = require('./SupplierPriceService');

const MAX_UNITS = 1000000;
const MAX_PLANS = 50;

const parseUnits = (value) => {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) throw fail('units must be a whole number of at least 1');
  const units = Number(text);
  if (units < 1 || units > MAX_UNITS) throw fail(`units must be between 1 and ${MAX_UNITS}`);
  return units;
};

// Supplier of a raw material (from the material master), shown so shortages can later be grouped by supplier
// and priced from the supplier price records (preferred supplier's current price). A raw material with no current
// price keeps its main supplier from the material master and has no price (unitPrice null).
const withSupplier = (raw, materials, prices = new Map()) => {
  const code = String(raw.materialCode);
  const record = prices.get(code);
  const master = materials.get(code);
  const unitPrice = record ? record.price : null;
  const shortage = Math.max(0, Number(raw.shortage) || 0);
  return {
    ...raw,
    supplierId: record ? record.supplierId : master?.supplierId || '',
    supplierNo: record ? record.supplierNo : master?.supplierNo || '',
    supplierName: record ? record.supplierName : master?.supplierName || '',
    unitPrice,
    shortageCost: unitPrice === null || raw.shortage === undefined ? null : round3(shortage * unitPrice)
  };
};

// Total cost of the shortages and how many short materials have no price yet
const costTotals = (rawTotals) => ({
  shortageCost: round3(rawTotals.reduce((sum, raw) => sum + (raw.shortageCost || 0), 0)),
  unpricedShortages: rawTotals.filter((raw) => Number(raw.shortage) > 0 && raw.unitPrice === null).length
});

// Read-only planning: what must be made, and which raw materials that needs, for N units of a SYCD.
class BomTrackerService {
  // Loads products, their variants and every balance needed to run the calculation for these SYCDs.
  async loadContext(sycdCodes) {
    const products = new Map();
    for (const code of sycdCodes) {
      if (products.has(code)) continue;
      const snapshot = await collections.products().doc(code).get();
      if (!snapshot.exists) throw new BomError('NOT_FOUND', `SYCD ${code} not found`);
      products.set(code, { sycdCode: snapshot.id, ...snapshot.data() });
    }

    const variantIds = new Set();
    products.forEach((product) => product.lines.forEach((line) => variantIds.add(line.variantId)));
    const variants = new Map();
    const snapshots = await Promise.all([...variantIds].map((id) => collections.variants().doc(id).get()));
    snapshots.forEach((snapshot) => { if (snapshot.exists) variants.set(snapshot.id, snapshot.data()); });
    for (const id of variantIds) {
      if (!variants.has(id)) throw new BomError('CONFLICT', `Variant ${id} used by a SYCD no longer exists`);
    }

    const ecCodes = new Set();
    const rawCodes = new Set();
    products.forEach((product) => product.lines.forEach((line) => ecCodes.add(line.ecCode)));
    variants.forEach((variant) => variant.lines.forEach((line) => rawCodes.add(line.materialCode)));

    const [materials, rowsByCode, activeSnapshots] = await Promise.all([
      loadMaterials(),
      BomStockService.ledgerRowsByCodes([...ecCodes, ...rawCodes]),
      Promise.all([...ecCodes].map(async (ec) => [ec, await BomStockService.activeVariantIds(ec)]))
    ]);
    const activeByEc = new Map(activeSnapshots);

    const ecBalances = new Map();
    variants.forEach((variant, id) => {
      ecBalances.set(id, BomStockService.variantBalance(rowsByCode.get(variant.ecCode) || [], id, activeByEc.get(variant.ecCode) || []));
    });
    const rawBalances = new Map();
    rawCodes.forEach((code) => rawBalances.set(code, BomStockService.rawBalance(rowsByCode.get(code) || [])));

    return { products, variants, materials, ecBalances, rawBalances, prices: await new SupplierPriceService().currentByMaterial() };
  }

  async tracker(sycdCodeInput, unitsInput) {
    const sycdCode = normalizeSycdCode(sycdCodeInput);
    const units = parseUnits(unitsInput === undefined ? 1 : unitsInput);
    const context = await this.loadContext([sycdCode]);
    const result = calculate({ ...context, product: context.products.get(sycdCode), units });
    result.rawTotals = (result.rawTotals || []).map((raw) => withSupplier(raw, context.materials, context.prices));
    // Cost of one Final Material (per unit) from today's prices; costComplete is false when a raw has no price
    const priceOf = new Map(result.rawTotals.map((raw) => [String(raw.materialCode), raw.unitPrice]));
    (result.ecs || []).forEach((ec) => {
      const raws = ec.raws || [];
      ec.costComplete = raws.length > 0 && raws.every((raw) => priceOf.get(String(raw.materialCode)) !== null && priceOf.get(String(raw.materialCode)) !== undefined);
      ec.unitCost = round3(raws.reduce((sum, raw) => sum + (Number(raw.qtyPerEc) || 0) * (priceOf.get(String(raw.materialCode)) || 0), 0));
    });
    result.costs = costTotals(result.rawTotals);
    return result;
  }

  // Raw materials consolidated over several SYCD plans. Stock is counted once: EC stock shared by two SYCDs
  // (same variant) is consumed by the first plan, and a raw material's stock is compared with the combined need.
  async summary(plansInput) {
    if (!Array.isArray(plansInput) || plansInput.length === 0) throw fail('plans must list at least one SYCD');
    if (plansInput.length > MAX_PLANS) throw fail(`At most ${MAX_PLANS} plans at once`);
    const plans = plansInput.map((plan) => ({ sycdCode: normalizeSycdCode(plan?.sycdCode), units: parseUnits(plan?.units) }));

    const context = await this.loadContext(plans.map((plan) => plan.sycdCode));
    const remainingEc = new Map(context.ecBalances);
    const totals = new Map();

    for (const plan of plans) {
      const result = calculate({ ...context, ecBalances: remainingEc, product: context.products.get(plan.sycdCode), units: plan.units });
      result.ecs.forEach((ec) => {
        const used = Math.min(remainingEc.get(ec.variantId) || 0, ec.required);
        remainingEc.set(ec.variantId, round3((remainingEc.get(ec.variantId) || 0) - used));
      });
      result.rawTotals.forEach((raw) => {
        const total = totals.get(raw.materialCode) || {
          materialCode: raw.materialCode, materialName: raw.materialName, unit: raw.unit, required: 0, inStock: raw.inStock, usedIn: []
        };
        total.required = round3(total.required + raw.required);
        if (!total.usedIn.includes(plan.sycdCode)) total.usedIn.push(plan.sycdCode);
        totals.set(raw.materialCode, total);
      });
    }

    const rawTotals = [...totals.values()]
      .map((total) => ({ ...total, shortage: round3(total.required - total.inStock) }))
      .map((total) => withSupplier(total, context.materials, context.prices))
      .sort((a, b) => String(a.materialCode).localeCompare(String(b.materialCode), undefined, { numeric: true }));
    return { rawTotals, costs: costTotals(rawTotals) };
  }
}

module.exports = BomTrackerService;
module.exports.parseUnits = parseUnits;
