// Pure tests (no database): the BOM requirement calculation.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calculate, canBuildUnits } = require('../utils/bomCalc');

const materials = {
  E1: { materialName: 'EC One', unit: 'EA' },
  E2: { materialName: 'EC Two', unit: 'EA' },
  R1: { materialName: 'Bolt', unit: 'EA' },
  R2: { materialName: 'Sheet', unit: 'KG' }
};
const variants = {
  'E1-V1': { label: 'E1 A', lines: [{ materialCode: 'R1', qtyPerUnit: 4 }, { materialCode: 'R2', qtyPerUnit: 0.5 }] },
  'E2-V1': { label: 'E2 A', lines: [{ materialCode: 'R1', qtyPerUnit: 2 }] }
};
const product = {
  sycdCode: 'S1', name: 'Product', revision: 3,
  lines: [{ ecCode: 'E1', variantId: 'E1-V1', qtyPerUnit: 2 }, { ecCode: 'E2', variantId: 'E2-V1', qtyPerUnit: 1 }]
};
const base = (extra) => ({ product, variants, materials, ecBalances: {}, rawBalances: {}, units: 10, ...extra });

test('shared raw materials add up across ECs and EC stock reduces what must be made', () => {
  const result = calculate(base({ ecBalances: { 'E1-V1': 5 }, rawBalances: { R1: 1000, R2: 1000 } }));
  const e1 = result.ecs.find((ec) => ec.ecCode === 'E1');
  const e2 = result.ecs.find((ec) => ec.ecCode === 'E2');
  assert.equal(e1.required, 20);
  assert.equal(e1.inStock, 5);
  assert.equal(e1.toMake, 15);
  assert.equal(e2.toMake, 10);
  // R1: 15 EC1 * 4 + 10 EC2 * 2 = 80 (one total for both ECs)
  const r1 = result.rawTotals.find((raw) => raw.materialCode === 'R1');
  assert.equal(r1.required, 80);
  assert.equal(result.rawTotals.find((raw) => raw.materialCode === 'R2').required, 7.5);
  assert.equal(result.summary.ecToMake, 25);
  assert.equal(result.summary.rawShortLines, 0);
  assert.equal(result.revision, 3);
});

test('EC stock above the demand never makes quantities negative', () => {
  const result = calculate(base({ ecBalances: { 'E1-V1': 500, 'E2-V1': 500 }, rawBalances: {} }));
  assert.ok(result.ecs.every((ec) => ec.toMake === 0));
  assert.deepEqual(result.rawTotals.map((raw) => raw.required), [0, 0]);
  assert.ok(result.rawTotals.every((raw) => raw.shortage === 0));
  assert.equal(result.summary.ecInStock, 30);
});

test('shortage is required minus stock and canBuildUnits is the largest N with no shortage', () => {
  const rawBalances = { R1: 100, R2: 1000 };
  const input = base({ rawBalances });
  const result = calculate({ ...input, units: 15 });
  assert.equal(result.rawTotals.find((raw) => raw.materialCode === 'R1').shortage, 150 - 100);
  assert.equal(result.summary.rawShortLines, 1);
  // per unit R1 need = 2*4 + 1*2 = 10 -> 100 / 10 = 10 units
  assert.equal(result.canBuildUnits, 10);
  assert.equal(calculate({ ...input, units: 10 }).rawTotals.every((raw) => raw.shortage === 0), true);
  assert.equal(calculate({ ...input, units: 11 }).rawTotals.some((raw) => raw.shortage > 0), true);
  assert.equal(canBuildUnits({ ...input }), 10);
});

test('canBuildUnits is 0 with no raw stock and capped when nothing limits it', () => {
  assert.equal(calculate(base({ rawBalances: {} })).canBuildUnits, 0);
  assert.equal(calculate(base({ ecBalances: { 'E1-V1': 1e9, 'E2-V1': 1e9 } })).canBuildUnits, 100000);
});

test('units must be a whole number of at least 1; quantities are rounded to 3 decimals', () => {
  assert.throws(() => calculate(base({ units: 0 })));
  assert.throws(() => calculate(base({ units: 1.5 })));
  const fractional = calculate(base({ units: 3, product: { ...product, lines: [{ ecCode: 'E1', variantId: 'E1-V1', qtyPerUnit: 0.3333 }] } }));
  assert.equal(fractional.ecs[0].required, 1);
  assert.ok(Number.isFinite(fractional.rawTotals[0].required));
});
