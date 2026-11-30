// Runs only against the Firestore emulator. Material <-> Supplier Master and Customer Material <-> Customer Master links.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const emulatorReady = Boolean(process.env.FIRESTORE_EMULATOR_HOST) && (process.env.GCLOUD_PROJECT || '').startsWith('demo-');

if (!emulatorReady) {
  test('party links (needs the Firestore emulator)', { skip: 'set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* to run' }, () => {});
} else {
  const { db } = require('../config/firebase');
  const masterService = require('../services/masterService');
  const BomProductService = require('../services/BomProductService');
  const BomVariantService = require('../services/BomVariantService');
  const products = new BomProductService();
  const variants = new BomVariantService();
  const actor = { email: 'test@example.com', userId: 'test' };
  const run = Math.random().toString(36).slice(2, 7).toUpperCase();
  const cleanup = [];
  const keep = (ref) => { cleanup.push(ref); return ref; };

  after(async () => { for (const ref of cleanup) await ref.delete().catch(() => {}); });

  test('material links to a supplier from the master, and the number comes from the master', async () => {
    const supplier = keep(db.collection('suppliers').doc());
    await supplier.set({ code: '69999', name: `Sup ${run}` });
    const created = await masterService.create({
      materialFlow: 'BOM', class: 'A', category: `Cat${run}`, materialName: `Link ${run}`, supplierId: supplier.id, supplierName: 'typed by screen', unit: 'EA'
    }, `ptest-${run}-1`);
    keep(db.collection('Master_material').doc(created.id));
    assert.equal(created.supplierNo, '69999');
    assert.equal(created.supplierName, `Sup ${run}`);

    await masterService.update(created.id, { supplierId: '' });
    const unlinked = await masterService.getById(created.id);
    assert.equal(unlinked.supplierNo, '');

    await assert.rejects(() => masterService.update(created.id, { supplierId: 'does-not-exist' }), (e) => e.code === 'VALIDATION');
    await assert.rejects(
      () => masterService.create({ materialFlow: 'BOM', class: 'A', category: `Cat${run}`, materialName: `Bad ${run}`, supplierId: 'nope', unit: 'EA' }, `ptest-${run}-2`),
      (e) => e.code === 'VALIDATION'
    );
  });

  test('customer material links to a customer from the master; a bad id is rejected', async () => {
    const customer = keep(db.collection('customers').doc());
    await customer.set({ code: '59999', name: `Cust ${run}` });
    const mat = async (suffix, flow) => {
      const ref = keep(db.collection('Master_material').doc());
      const materialCode = `P${run}${suffix}`;
      await ref.set({ materialCode, materialName: `M ${materialCode}`, materialFlow: flow, class: flow === 'FIN' ? 'F' : 'A', unit: 'EA', status: 'active' });
      return materialCode;
    };
    const ec = await mat('E', 'FIN');
    const raw = await mat('R', 'BOM');
    const variant = await variants.create({ ecCode: ec, label: `V ${run}`, lines: [{ materialCode: raw, qtyPerUnit: 1 }] }, actor);
    keep(db.collection('bom_variants').doc(variant.variantId));
    const sycdCode = `PT${run}`;
    const lines = [{ ecCode: ec, variantId: variant.variantId, qtyPerUnit: 1 }];

    await assert.rejects(() => products.create({ sycdCode, name: 'x', customerId: 'nope', lines }, actor), /Customer not found/);
    const product = await products.create({ sycdCode, name: 'x', customerId: customer.id, lines }, actor);
    keep(db.collection('bom_products').doc(sycdCode));
    keep(db.collection('bom_product_revisions').doc(`${sycdCode}_r1`));
    keep(db.collection('bom_product_revisions').doc(`${sycdCode}_r2`));
    assert.equal(product.customerNo, '59999');
    assert.equal(product.customer, `Cust ${run}`);

    const updated = await products.update(sycdCode, { name: 'x', lines, expectedRevision: 1 }, actor);
    assert.equal(updated.customerNo, '59999', 'omitting customerId keeps the link');
    const cleared = await products.update(sycdCode, { name: 'x', lines, customerId: '', expectedRevision: 2 }, actor);
    assert.equal(cleared.customerNo, '');
    keep(db.collection('bom_product_revisions').doc(`${sycdCode}_r3`));
  });
}
