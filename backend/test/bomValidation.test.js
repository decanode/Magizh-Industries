// Pure tests (no database): BOM validation rules from the contract.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  signatureOf, validateVariantLines, validateProductLines, validateProductHeader, validateLabel, checkQty
} = require('../utils/bomValidation');
const { buildPlan } = require('../utils/bomUpload');

const materials = new Map([
  ['EC1', { materialCode: 'EC1', materialFlow: 'FIN', status: 'active', materialName: 'EC One', unit: 'EA' }],
  ['EC2', { materialCode: 'EC2', materialFlow: 'FIN', status: 'active', materialName: 'EC Two', unit: 'EA' }],
  ['R1', { materialCode: 'R1', materialFlow: 'BOM', status: 'active', materialName: 'Bolt', unit: 'EA' }],
  ['R2', { materialCode: 'R2', materialFlow: 'BOM', status: 'active', materialName: 'Sheet', unit: 'KG' }],
  ['R3', { materialCode: 'R3', materialFlow: 'BOM', status: 'archived', materialName: 'Old', unit: 'EA' }]
]);

test('signature ignores order and rounds quantities to 3 decimals', () => {
  const a = signatureOf([{ materialCode: 'R1', qtyPerUnit: 2 }, { materialCode: 'R2', qtyPerUnit: 0.5 }]);
  const b = signatureOf([{ materialCode: 'R2', qtyPerUnit: 0.5 }, { materialCode: 'R1', qtyPerUnit: 2.0001 }]);
  const c = signatureOf([{ materialCode: 'R1', qtyPerUnit: 3 }, { materialCode: 'R2', qtyPerUnit: 0.5 }]);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('variant lines: unknown, archived, wrong-flow, self, duplicate, bad quantity and empty are rejected', () => {
  const check = (lines) => validateVariantLines(lines, 'EC1', materials).errors.join(' | ');
  assert.match(check([]), /at least one/);
  assert.match(check([{ materialCode: 'NOPE', qtyPerUnit: 1 }]), /does not exist/);
  assert.match(check([{ materialCode: 'R3', qtyPerUnit: 1 }]), /archived/);
  assert.match(check([{ materialCode: 'EC2', qtyPerUnit: 1 }]), /not a raw material/);
  assert.match(check([{ materialCode: 'EC1', qtyPerUnit: 1 }]), /itself/);
  assert.match(check([{ materialCode: 'R1', qtyPerUnit: 1 }, { materialCode: 'R1', qtyPerUnit: 2 }]), /twice/);
  for (const qty of [0, -1, 'abc', NaN, Infinity, null, 1.2345]) {
    assert.ok(check([{ materialCode: 'R1', qtyPerUnit: qty }]), `quantity ${qty} must be rejected`);
  }
  const ok = validateVariantLines([{ materialCode: 'R2', qtyPerUnit: 0.25 }], 'EC1', materials);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.lines[0].unit, 'KG');
});

test('product lines: variant must be active and belong to the EC, an EC once, quantity > 0', () => {
  const variants = new Map([
    ['EC1-V1', { ecCode: 'EC1', status: 'active' }],
    ['EC1-V2', { ecCode: 'EC1', status: 'archived' }],
    ['EC2-V1', { ecCode: 'EC2', status: 'active' }]
  ]);
  const check = (lines) => validateProductLines(lines, materials, variants).errors.join(' | ');
  assert.match(check([]), /at least one/);
  assert.match(check([{ ecCode: 'EC1', variantId: 'EC1-V2', qtyPerUnit: 1 }]), /archived/);
  assert.match(check([{ ecCode: 'EC1', variantId: 'EC2-V1', qtyPerUnit: 1 }]), /belongs to EC EC2/);
  assert.match(check([{ ecCode: 'EC1', variantId: 'EC1-V9', qtyPerUnit: 1 }]), /does not exist/);
  assert.match(check([{ ecCode: 'EC1', variantId: 'EC1-V1', qtyPerUnit: 1 }, { ecCode: 'EC1', variantId: 'EC1-V1', qtyPerUnit: 1 }]), /twice/);
  assert.match(check([{ ecCode: 'R1', variantId: 'EC1-V1', qtyPerUnit: 1 }]), /not a finished good/);
  assert.match(check([{ ecCode: 'EC1', variantId: 'EC1-V1', qtyPerUnit: 0 }]), /greater than 0/);
  assert.equal(check([{ ecCode: 'EC1', variantId: 'EC1-V1', qtyPerUnit: 2 }, { ecCode: 'EC2', variantId: 'EC2-V1', qtyPerUnit: 1 }]), '');
});

test('SYCD code, name and label rules', () => {
  assert.equal(validateProductHeader({ sycdCode: ' sycd839 ', name: 'X' }).value.sycdCode, 'SYCD839');
  assert.equal(validateProductHeader({ sycdCode: 'SYCD839', name: 'X' }).value.customer, 'Schneider');
  assert.ok(validateProductHeader({ sycdCode: 'a', name: 'X' }).errors.length);
  assert.ok(validateProductHeader({ sycdCode: 'bad code!', name: 'X' }).errors.length);
  assert.ok(validateProductHeader({ sycdCode: 'SYCD1', name: '' }).errors.length);
  assert.ok(validateLabel('  ').error);
  assert.equal(checkQty(0.001, 'q'), null);
});

test('upload plan: reuse by signature, new variant, row errors and inconsistent rows', () => {
  const existing = { variantId: 'EC1-V1', ecCode: 'EC1', variantNo: 1, label: 'EC1 - Rev A', status: 'active', signature: signatureOf([{ materialCode: 'R1', qtyPerUnit: 4 }]) };
  const ctx = { materials, archivedCodes: new Set(), activeByName: new Map(), archivedNames: new Set(), variantsByEc: new Map([['EC1', [existing]]]), products: new Map() };
  const row = (n, over) => ({ row: n, sycdCode: 'SYCD1', sycdName: 'One', ecCode: 'EC1', label: 'EC1 - Rev A', ecQty: 2, rawCode: 'R1', rawQty: 4, ...over });

  const reuse = buildPlan([row(2)], ctx);
  assert.deepEqual(reuse.errors, []);
  assert.equal(reuse.plan.products[0].lines[0].variantId, 'EC1-V1');
  assert.match(reuse.warnings[0].message, /Reuses EC1-V1/);

  const fresh = buildPlan([row(2, { rawQty: 5, label: 'EC1 - Rev B' })], ctx);
  assert.equal(fresh.plan.variants.length, 1);
  assert.equal(fresh.plan.products[0].lines[0].newVariantRef, fresh.plan.variants[0].ref);

  const named = { label: 'EC1 - New' };
  const bad = buildPlan([row(2, named), row(3, { ...named, rawCode: 'R9' }), row(4, { ...named, ecQty: 3, rawCode: 'R2' }), row(5, { ...named, rawCode: 'R3' })], ctx);
  assert.equal(bad.errors.length, 3);
  assert.deepEqual(bad.errors.map((e) => e.row), [3, 4, 5]);
  assert.deepEqual(bad.plan, { products: [], variants: [], materials: [], matched: [] });

  // a new raw list may not reuse the label of a different existing variant
  const clash = buildPlan([row(2, { rawQty: 9 })], ctx);
  assert.match(clash.errors[0].message, /already used by a different variant/);
});
