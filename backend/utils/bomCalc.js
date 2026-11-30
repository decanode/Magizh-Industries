// Pure requirement calculation for a SYCD (contract section 4). No database access.
const round3 = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.round((number + Number.EPSILON) * 1000) / 1000;
};

const CAP_UNITS = 100000;

// Collections may be Map or plain object.
const get = (collection, key) => (collection instanceof Map ? collection.get(key) : collection?.[key]);

// input.product: { sycdCode, name, revision, lines:[{ecCode, variantId, qtyPerUnit}] }
// input.variants: variantId -> { label, lines:[{materialCode, qtyPerUnit, unit}] }
// input.materials: code -> { materialName, unit }
// input.ecBalances: variantId -> balance;  input.rawBalances: materialCode -> balance
const planFor = (input, units) => {
  const { product, variants, materials, ecBalances, rawBalances } = input;
  const ecs = [];
  const rawMap = new Map();

  for (const line of product.lines || []) {
    const variant = get(variants, line.variantId);
    const required = round3(units * Number(line.qtyPerUnit));
    const inStock = round3(get(ecBalances, line.variantId));
    const toMake = round3(required - inStock);
    const ec = get(materials, line.ecCode);

    const raws = (variant?.lines || []).map((raw) => {
      const material = get(materials, raw.materialCode);
      const rawRequired = round3(toMake * Number(raw.qtyPerUnit));
      const total = rawMap.get(raw.materialCode) || {
        materialCode: raw.materialCode,
        materialName: material?.materialName || raw.materialCode,
        unit: material?.unit || raw.unit || 'EA',
        required: 0
      };
      total.required = round3(total.required + rawRequired);
      rawMap.set(raw.materialCode, total);
      return {
        materialCode: raw.materialCode,
        materialName: material?.materialName || raw.materialCode,
        unit: material?.unit || raw.unit || 'EA',
        qtyPerEc: round3(raw.qtyPerUnit),
        required: rawRequired
      };
    });

    ecs.push({
      ecCode: line.ecCode,
      ecName: ec?.materialName || line.ecCode,
      variantId: line.variantId,
      variantLabel: variant?.label || '',
      qtyPerUnit: round3(line.qtyPerUnit),
      required,
      inStock,
      toMake,
      raws
    });
  }

  const rawTotals = [...rawMap.values()]
    .map((total) => {
      const inStock = round3(get(rawBalances, total.materialCode));
      return { ...total, inStock, shortage: round3(total.required - inStock) };
    })
    .sort((a, b) => String(a.materialCode).localeCompare(String(b.materialCode), undefined, { numeric: true }));

  return { ecs, rawTotals };
};

const canBuild = (input, units) => planFor(input, units).rawTotals.every((total) => total.shortage === 0);

// Largest N in [0, CAP_UNITS] whose plan has no raw shortage (shortage never shrinks as N grows).
const canBuildUnits = (input) => {
  if (canBuild(input, CAP_UNITS)) return CAP_UNITS;
  let low = 0;
  let high = CAP_UNITS;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (canBuild(input, mid)) low = mid;
    else high = mid - 1;
  }
  return low;
};

const calculate = (input) => {
  const units = Number(input.units);
  if (!Number.isInteger(units) || units < 1) throw new Error('units must be a whole number of at least 1');
  const { ecs, rawTotals } = planFor(input, units);
  const sum = (items, pick) => round3(items.reduce((acc, item) => acc + pick(item), 0));

  return {
    sycdCode: input.product.sycdCode,
    name: input.product.name,
    revision: input.product.revision,
    units,
    canBuildUnits: canBuildUnits(input),
    summary: {
      ecRequired: sum(ecs, (ec) => ec.required),
      // stock that actually covers the demand (never more than required)
      ecInStock: sum(ecs, (ec) => Math.min(ec.inStock, ec.required)),
      ecToMake: sum(ecs, (ec) => ec.toMake),
      rawShortLines: rawTotals.filter((total) => total.shortage > 0).length
    },
    ecs,
    rawTotals
  };
};

module.exports = { calculate, canBuildUnits, round3, CAP_UNITS };
