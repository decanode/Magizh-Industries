// Customer prices, relationships, and the Excel price upload (pure parts always; service parts need the emulator).
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { validateCustomerPriceInput, findCustomerConflicts } = require('../utils/customerPrice');
const { bestPerPair, unitCostOf } = require('../utils/relationships');
const { buildTemplate, parseRows, buildPlan, toIsoDate } = require('../utils/priceUpload');

test('customer price validation and final price', () => {
  const ok = validateCustomerPriceInput({ price: '200', discountPct: '10', validFrom: '2026-01-01' });
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.value.finalPrice, 180);
  assert.equal(validateCustomerPriceInput({ price: '200', validFrom: '2026-01-01' }).value.finalPrice, 200, 'blank discount = 0');
  assert.ok(validateCustomerPriceInput({ price: '200', discountPct: '101', validFrom: '2026-01-01' }).errors.length);
  assert.ok(validateCustomerPriceInput({ price: '-5', validFrom: '2026-01-01' }).errors.length);
});

test('customer overlap is per customer', () => {
  const a = { id: 'a', customerId: 'c1', validFrom: '2026-01-01', validTo: '2026-12-31', active: true };
  assert.equal(findCustomerConflicts({ id: 'n', customerId: 'c1', validFrom: '2026-06-01', validTo: '' }, [a]).length, 1);
  assert.equal(findCustomerConflicts({ id: 'n', customerId: 'c2', validFrom: '2026-06-01', validTo: '' }, [a]).length, 0);
  assert.equal(findCustomerConflicts({ id: 'n', customerId: 'c1', validFrom: '2027-01-01', validTo: '' }, [a]).length, 0);
});

test('best row per pair: current, else upcoming, else latest expired', () => {
  const today = '2026-05-10';
  const key = (r) => r.k;
  const rows = [
    { id: 1, k: 'x', validFrom: '2025-01-01', validTo: '2025-12-31' },
    { id: 2, k: 'x', validFrom: '2026-06-01', validTo: '' },
    { id: 3, k: 'y', validFrom: '2025-01-01', validTo: '2025-06-30' },
    { id: 4, k: 'y', validFrom: '2025-07-01', validTo: '2025-12-31' },
    { id: 5, k: 'z', validFrom: '2026-01-01', validTo: '' },
    { id: 6, k: 'z', validFrom: '2025-01-01', validTo: '2025-12-31' }
  ];
  const out = Object.fromEntries(bestPerPair(rows, key, today).map((r) => [r.k, r]));
  assert.equal(out.x.id, 2); assert.equal(out.x.status, 'upcoming');
  assert.equal(out.y.id, 4); assert.equal(out.y.status, 'expired');
  assert.equal(out.z.id, 5); assert.equal(out.z.status, 'current');
});

test('unit cost needs every raw priced', () => {
  const prices = new Map([['A', 2], ['B', 3]]);
  assert.deepEqual(unitCostOf([{ materialCode: 'A', qtyPerUnit: 2 }, { materialCode: 'B', qtyPerUnit: 1 }], prices), { cost: 7, complete: true });
  assert.equal(unitCostOf([{ materialCode: 'A', qtyPerUnit: 1 }, { materialCode: 'Z', qtyPerUnit: 1 }], prices).complete, false);
  assert.equal(unitCostOf([], prices).cost, null);
});

test('dates in several Excel forms', () => {
  assert.equal(toIsoDate('2026-1-5'), '2026-01-05');
  assert.equal(toIsoDate('05/01/2026'), '2026-01-05');
  assert.equal(toIsoDate(46023), '2026-01-01');
  assert.equal(toIsoDate(''), '');
});

const fileOf = (kind, rows) => {
  const spec = require('../utils/priceUpload').KINDS[kind];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([spec.headers, ...rows]), spec.sheet);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
};

test('upload plan: resolves by number or name, flags bad rows and overlaps inside the file', () => {
  const ctx = {
    parties: [{ id: 's1', code: '60001', name: 'Alpha' }, { id: 's2', code: '60002', name: 'Beta' }],
    materials: new Map([['10001', { materialCode: '10001', materialName: 'Bolt', materialFlow: 'BOM' }], ['50001', { materialCode: '50001', materialName: 'Panel', materialFlow: 'FIN' }]]),
    existing: []
  };
  const rows = parseRows(fileOf('supplier', [
    ['60001', '', '10001', '', 'P1', 5, '2026-01-01', '2026-06-30', 'Y'],
    ['', 'beta', '', 'bolt', '', 4, '2026-01-01', '', 'N'],
    ['60001', '', '10001', '', '', 6, '2026-06-01', '', ''],
    ['60009', '', '10001', '', '', 6, '2026-06-01', '', ''],
    ['60002', '', '50001', '', '', 6, '2026-06-01', '', '']
  ]), 'supplier');
  const plan = buildPlan('supplier', rows, ctx);
  assert.equal(plan.items.length, 2);
  const messages = plan.errors.map((e) => `${e.row}:${e.message}`).join('|');
  assert.match(messages, /4:.*already has a price/);
  assert.match(messages, /5:Supplier "60009" was not found/);
  assert.match(messages, /6:.*not a raw material/);
  assert.ok(buildTemplate('customer').length > 100);
});

const emulatorReady = Boolean(process.env.FIRESTORE_EMULATOR_HOST) && (process.env.GCLOUD_PROJECT || '').startsWith('demo-');

if (!emulatorReady) {
  test('customer price service (needs the Firestore emulator)', { skip: 'set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* to run' }, () => {});
} else {
  const { db } = require('../config/firebase');
  const CustomerPriceService = require('../services/CustomerPriceService');
  const RelationshipService = require('../services/RelationshipService');
  const PriceUploadService = require('../services/PriceUploadService');
  const SupplierPriceService = require('../services/SupplierPriceService');
  const actor = { email: 'test@example.com', userId: 'test' };
  const run = Math.random().toString(36).slice(2, 7).toUpperCase();
  const cleanup = [];
  const keep = (ref) => { cleanup.push(ref); return ref; };
  after(async () => { for (const ref of cleanup) await ref.delete().catch(() => {}); });

  test('customer price, relationship margin and the upload on the emulator', async () => {
    const mat = async (suffix, flow) => {
      const ref = keep(db.collection('Master_material').doc());
      const materialCode = `CP${run}${suffix}`;
      await ref.set({ materialCode, materialName: `Mat ${materialCode}`, materialFlow: flow, class: flow === 'FIN' ? 'F' : 'A', unit: 'EA', status: 'active' });
      return materialCode;
    };
    const ec = await mat('E', 'FIN');
    const raw = await mat('R', 'BOM');
    const customer = keep(db.collection('customers').doc()); await customer.set({ code: '59981', name: `Cu ${run}` });
    const supplier = keep(db.collection('suppliers').doc()); await supplier.set({ code: '69981', name: `Su ${run}` });
    const variant = keep(db.collection('bom_variants').doc(`${ec}-V1`));
    await variant.set({ variantId: `${ec}-V1`, variantNo: 1, ecCode: ec, status: 'active', lines: [{ materialCode: raw, qtyPerUnit: 2 }] });

    const customers = new CustomerPriceService();
    const suppliers = new SupplierPriceService();
    await assert.rejects(() => customers.create({ customerId: customer.id, materialCode: raw, price: 1, validFrom: '2020-01-01' }, actor), /Final Materials/);
    const price = await customers.create({ customerId: customer.id, materialCode: ec, customerMaterialNo: 'X-1', price: 100, discountPct: 10, validFrom: '2020-01-01' }, actor);
    keep(db.collection('customer_material_prices').doc(price.id));
    assert.equal(price.finalPrice, 90);
    await assert.rejects(() => customers.create({ customerId: customer.id, materialCode: ec, price: 1, validFrom: '2021-01-01' }, actor), /already has a price/);

    const sp = await suppliers.create({ supplierId: supplier.id, materialCode: raw, price: 10, validFrom: '2020-01-01', preferred: true }, actor);
    keep(db.collection('supplier_material_info').doc(sp.id));

    const rel = await new RelationshipService().get();
    const row = rel.customerMaterials.find((r) => r.materialCode === ec);
    assert.equal(row.materialCost, 20);
    assert.equal(row.marginAmount, 70);
    assert.equal(row.marginPct, 77.78);
    assert.ok(rel.supplierMaterials.some((r) => r.materialCode === raw && r.status === 'current'));

    // upload: preview saves nothing, commit saves all, a repeat is refused (overlap)
    const uploads = new PriceUploadService();
    const body = { fileName: 'p.xlsx', fileBase64: fileOf('customer', [['59981', '', ec, '', 'X-2', 80, 0, '2019-01-01', '2019-12-31']]).toString('base64') };
    const before = (await db.collection('customer_material_prices').where('materialCode', '==', ec).get()).size;
    const preview = await uploads.preview('customer', body);
    assert.equal(preview.valid, true);
    assert.equal((await db.collection('customer_material_prices').where('materialCode', '==', ec).get()).size, before);
    const committed = await uploads.commit('customer', body, actor);
    assert.equal(committed.created, 1);
    (await db.collection('customer_material_prices').where('materialCode', '==', ec).get()).docs.forEach((d) => keep(d.ref));
    assert.equal((await uploads.preview('customer', body)).valid, false);
    await assert.rejects(() => uploads.commit('customer', body, actor), /already has a price/);
  });
}
