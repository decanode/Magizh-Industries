// Pure helpers for the Relationships views: best price row per pair, and the material cost of a Final Material.
const { statusOf, daysLeft, todayIso } = require('./supplierPrice');
const { round } = require('./customerPrice');

const rank = (record, today) => {
  const status = statusOf(record, today);
  return status === 'current' ? 0 : status === 'upcoming' ? 1 : 2;
};

// One row per pair (keyOf(record)): the price valid today, else the next one starting, else the latest that ended.
const bestPerPair = (records, keyOf, today = todayIso()) => {
  const best = new Map();
  records.filter((r) => r.active !== false).forEach((record) => {
    const key = keyOf(record);
    const held = best.get(key);
    if (!held) { best.set(key, record); return; }
    const a = rank(record, today);
    const b = rank(held, today);
    if (a !== b) { if (a < b) best.set(key, record); return; }
    if (a === 1) { if (record.validFrom < held.validFrom) best.set(key, record); return; }
    // current or expired: the one ending latest (open ended counts as latest)
    if ((record.validTo || '9999-12-31') > (held.validTo || '9999-12-31')) best.set(key, record);
  });
  return [...best.values()].map((record) => ({ ...record, status: statusOf(record, today), daysLeft: daysLeft(record, today) }));
};

// Cost of one Final Material from its variant lines and today's raw material prices (Map materialCode -> price).
const unitCostOf = (variantLines, priceByMaterial) => {
  const lines = variantLines || [];
  if (lines.length === 0) return { cost: null, complete: false };
  let cost = 0;
  let complete = true;
  lines.forEach((line) => {
    const price = priceByMaterial.get(String(line.materialCode));
    if (price === undefined || price === null) complete = false;
    else cost += Number(line.qtyPerUnit) * price;
  });
  return { cost: round(cost, 4), complete };
};

module.exports = { bestPerPair, unitCostOf };
