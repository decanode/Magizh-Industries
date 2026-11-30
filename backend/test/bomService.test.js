// Runs only against the Firestore emulator (skips otherwise). Covers variants, products, stock rule and the SYCD
// rule of sales orders. All data it creates uses a random prefix and is removed afterwards.
const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');

const emulatorReady =
  Boolean(process.env.FIRESTORE_EMULATOR_HOST) && (process.env.GCLOUD_PROJECT || '').startsWith('demo-');

if (!emulatorReady) {
  test('bom service (needs the Firestore emulator)', {
    skip: 'set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* to run'
  }, () => {});
} else {
  const admin = require('firebase-admin');
  const { db } = require('../config/firebase');
  const BomVariantService = require('../services/BomVariantService');
  const BomProductService = require('../services/BomProductService');
  const BomStockService = require('../services/BomStockService');
  const SalesOrderService = require('../services/SalesOrderService');
  const stockEntryService = require('../services/stockEntryService');
  const { financialYearOf } = require('../utils/documentNumber');

  const variants = new BomVariantService();
  const products = new BomProductService();
  const orders = new SalesOrderService();
  const actor = { email: 'test@example.com', firstName: 'Test', userId: 'test' };
  const run = Math.random().toString(36).slice(2, 7).toUpperCase();
  const ids = { materials: [], codes: [], sycds: [], orders: [], requests: [], customers: [] };
  const counterRef = db.collection('counters').doc(`SO-${financialYearOf()}`);
  let counterBefore;
  const key = () => `bomtest-${run}-${Math.random().toString(36).slice(2)}`;

  const makeMaterial = async (suffix, flow, extra = {}) => {
    const materialCode = `T${run}${suffix}`;
    const ref = db.collection('Master_material').doc();
    await ref.set({
      materialCode, materialName: `Test ${materialCode}`, materialFlow: flow, class: flow === 'FIN' ? 'F' : 'A', unit: 'EA',
      catNo: 'C1', hsnCode: '8537', cgst: '9', sgst: '9', igst: '', costPerItem: '100', status: 'active', ...extra
    });
    ids.materials.push(ref.id);
    ids.codes.push(materialCode);
    return { id: ref.id, materialCode };
  };
  const creditEc = (material, variantId, quantity) =>
    stockEntryService.createWithVariant({
      materialCode: material.materialCode, materialName: `Test ${material.materialCode}`, quantity, unit: 'EA', entryType: 'Credit', createdBy: 'test'
    }, variantId);
  const balance = async (ecCode, variantId) => BomStockService.balanceOfVariant(ecCode, variantId);
  const rawLines = (a, b) => [{ materialCode: a.materialCode, qtyPerUnit: 4 }, { materialCode: b.materialCode, qtyPerUnit: 0.5 }];
  const failsWith = async (promise, code) => assert.rejects(promise, (error) => { assert.equal(error.code, code, error.message); return true; });

  let ecA, ecB, ecOther, r1, r2, r3;
  let customerId;

  before(async () => {
    counterBefore = await counterRef.get();
    [ecA, ecB, ecOther, r1, r2, r3] = [
      await makeMaterial('EA', 'FIN'), await makeMaterial('EB', 'FIN'), await makeMaterial('EO', 'FIN'),
      await makeMaterial('R1', 'BOM'), await makeMaterial('R2', 'BOM'), await makeMaterial('R3', 'BOM')
    ];
    const customer = db.collection('customers').doc();
    await customer.set({
      code: `T${run}`, name: 'Test Customer', gstin: '33AAAAA0000A1Z5', paymentTermsDays: 45,
      addresses: [
        { id: 'bill', type: 'billing', line1: '1 Bill St', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' },
        { id: 'ship', type: 'shipping', line1: '2 Ship St', city: 'Madurai', state: 'Tamil Nadu', pincode: '625001' }
      ]
    });
    customerId = customer.id;
    ids.customers.push(customer.id);
  });

  after(async () => {
    const del = async (snapshot) => Promise.all(snapshot.docs.map((doc) => doc.ref.delete()));
    for (const code of ids.codes) {
      await del(await db.collection('bom_variants').where('ecCode', '==', code).get());
      await del(await db.collection('Stock_Entry').where('materialCode', '==', code).get());
      await db.collection('bom_counters').doc(`variant-${code}`).delete();
    }
    for (const sycd of ids.sycds) {
      await db.collection('bom_products').doc(sycd).delete();
      await del(await db.collection('bom_product_revisions').where('sycdCode', '==', sycd).get());
    }
    await Promise.all(ids.orders.map((id) => db.collection('sales_orders').doc(id).delete()));
    await Promise.all(ids.requests.map((k) => db.collection('Request_tracking').doc(`so-${k}`).delete()));
    await Promise.all(ids.materials.map((id) => db.collection('Master_material').doc(id).delete()));
    await Promise.all(ids.customers.map((id) => db.collection('customers').doc(id).delete()));
    if (counterBefore.exists) await counterRef.set(counterBefore.data());
    else await counterRef.delete();
  });

  test('variants: concurrent creates get distinct numbers; same raw list matches regardless of order', async () => {
    const created = await Promise.all([1, 2, 3].map((n) => variants.create({ ecCode: ecA.materialCode, label: `A${n}`, lines: n === 1 ? rawLines(r1, r2) : [{ materialCode: r1.materialCode, qtyPerUnit: n }] }, actor)));
    assert.deepEqual(created.map((v) => v.variantNo).sort(), [1, 2, 3]);
    const first = created.find((v) => v.label === 'A1');

    const matches = await variants.match({ ecCode: ecA.materialCode, lines: [{ materialCode: r2.materialCode, qtyPerUnit: 0.5 }, { materialCode: r1.materialCode, qtyPerUnit: 4 }] });
    assert.deepEqual(matches.map((m) => m.variantId), [first.variantId]);

    await failsWith(variants.create({ ecCode: ecA.materialCode, label: 'a1', lines: rawLines(r1, r2) }, actor), 'VALIDATION'); // label unique
    await failsWith(variants.create({ ecCode: ecA.materialCode, label: 'X', lines: [{ materialCode: ecB.materialCode, qtyPerUnit: 1 }] }, actor), 'VALIDATION'); // not a raw material
    await failsWith(variants.get('nope-V1'), 'NOT_FOUND');
  });

  test('products: revisions, stale save, shared variant edit, archive guards', async () => {
    const v1 = await variants.create({ ecCode: ecB.materialCode, label: 'B1', lines: rawLines(r1, r2) }, actor);
    const sycd1 = `TS${run}1`;
    const sycd2 = `TS${run}2`;
    ids.sycds.push(sycd1, sycd2);
    const line = { ecCode: ecB.materialCode, variantId: v1.variantId, qtyPerUnit: 2 };

    const p1 = await products.create({ sycdCode: sycd1.toLowerCase(), name: 'P1', lines: [line] }, actor);
    assert.equal(p1.sycdCode, sycd1);
    assert.equal(p1.revision, 1);
    await failsWith(products.create({ sycdCode: sycd1, name: 'dup', lines: [line] }, actor), 'CONFLICT');
    await products.create({ sycdCode: sycd2, name: 'P2', lines: [line] }, actor);

    const p1b = await products.update(sycd1, { name: 'P1 renamed', lines: [{ ...line, qtyPerUnit: 3 }], expectedRevision: 1 }, actor);
    assert.equal(p1b.revision, 2);
    await failsWith(products.update(sycd1, { lines: [line], expectedRevision: 1 }, actor), 'STALE_REVISION');
    assert.deepEqual((await products.revisions(sycd1)).map((r) => r.revision), [2, 1]);
    assert.equal((await products.get(sycd1)).lines[0].variantLabel, 'B1');

    // the variant is shared by two active SYCDs
    await failsWith(variants.update(v1.variantId, { lines: [{ materialCode: r1.materialCode, qtyPerUnit: 9 }] }, actor), 'SHARED_VARIANT');
    const edited = await variants.update(v1.variantId, { lines: [{ materialCode: r1.materialCode, qtyPerUnit: 9 }], confirmSharedEdit: true }, actor);
    assert.notEqual(edited.signature, v1.signature);

    // clone = new variant number, same lines
    const clone = await variants.clone(v1.variantId, { label: 'B1 copy' }, actor);
    assert.equal(clone.variantNo, 2);
    assert.equal(clone.signature, edited.signature);

    await failsWith(variants.archive(v1.variantId, actor), 'IN_USE'); // used by SYCDs
    await creditEc(ecB, clone.variantId, 4);
    await failsWith(variants.archive(clone.variantId, actor), 'IN_USE'); // has stock
    const spare = await variants.clone(v1.variantId, { label: 'B1 spare' }, actor);
    assert.equal((await variants.archive(spare.variantId, actor)).status, 'archived');
    await failsWith(products.create({ sycdCode: `TS${run}3`, name: 'x', lines: [{ ...line, variantId: spare.variantId }] }, actor), 'VALIDATION'); // archived variant

    assert.equal((await products.archive(sycd2, actor)).status, 'archived');
    await failsWith(products.update(sycd2, { lines: [line], expectedRevision: 1 }, actor), 'ARCHIVED');
  });

  test('stock rule: untagged stock belongs to a single active variant only; entries are tagged', async () => {
    const ec = await makeMaterial('EC', 'FIN');
    const first = await variants.create({ ecCode: ec.materialCode, label: 'C1', lines: rawLines(r1, r2) }, actor);
    // legacy untagged stock row
    await db.collection('Stock_Entry').add({ materialCode: ec.materialCode, materialName: 'x', quantity: 7, unit: 'EA', entryType: 'Credit', createdAt: new Date().toISOString() });

    let view = await BomStockService.variantsForMaterial(ec.materialCode);
    assert.equal(view.variants[0].balance, 7);
    assert.equal(view.unassigned, 0);

    const auto = await creditEc(ec, '', 3); // exactly one variant: tagged automatically
    assert.equal(auto.variantId, first.variantId);

    const second = await variants.create({ ecCode: ec.materialCode, label: 'C2', lines: [{ materialCode: r3.materialCode, qtyPerUnit: 1 }] }, actor);
    view = await BomStockService.variantsForMaterial(ec.materialCode);
    assert.deepEqual(Object.fromEntries(view.variants.map((v) => [v.variantId, v.balance])), { [first.variantId]: 3, [second.variantId]: 0 });
    assert.equal(view.unassigned, 7);

    await failsWith(creditEc(ec, '', 1), 'VARIANT_REQUIRED');
    await failsWith(creditEc(ec, 'bogus-V9', 1), 'INVALID_VARIANT');
    assert.equal((await creditEc(ec, second.variantId, 5)).variantId, second.variantId);

    const plain = await creditEc(r1, '', 2); // raw materials stay untagged
    assert.equal(plain.variantId, undefined);
    await failsWith(creditEc(r1, 'x-V1', 1), 'INVALID_VARIANT');
  });

  test('sales orders: SYCD required, line must be in the BOM, correct variant debited and credited back, old orders unchanged', async () => {
    const ec = await makeMaterial('EO2', 'FIN');
    const v1 = await variants.create({ ecCode: ec.materialCode, label: 'O1', lines: rawLines(r1, r2) }, actor);
    const v2 = await variants.create({ ecCode: ec.materialCode, label: 'O2', lines: [{ materialCode: r3.materialCode, qtyPerUnit: 1 }] }, actor);
    const sycd = `TS${run}O`;
    ids.sycds.push(sycd);
    await products.create({ sycdCode: sycd, name: 'Order SYCD', lines: [{ ecCode: ec.materialCode, variantId: v1.variantId, qtyPerUnit: 1 }] }, actor);
    await creditEc(ec, v1.variantId, 10);
    await creditEc(ec, v2.variantId, 5);
    await creditEc(ecOther, '', 20);

    const make = (lines, extra = {}) => ({ customerId, billToId: 'bill', shipToId: 'ship', sycdCode: sycd, lines, ...extra });
    const create = async (input) => {
      const k = key();
      const created = await orders.create(input, actor, k);
      ids.orders.push(created.id);
      ids.requests.push(k);
      return created;
    };

    // required SYCD and BOM membership
    await failsWith(orders.create(make([{ materialId: ec.id, quantity: 1, unitPrice: 100 }], { sycdCode: '' }), actor, key()), 'VALIDATION');
    await failsWith(orders.create(make([{ materialId: ecOther.id, quantity: 1, unitPrice: 100 }]), actor, key()), 'VALIDATION');
    await failsWith(orders.create(make([{ materialId: ec.id, quantity: 1, unitPrice: 100 }], { sycdCode: 'NOSUCH' }), actor, key()), 'VALIDATION');

    // available is the variant's stock, not the EC total
    const pick = await orders.listSellableMaterials(sycd);
    assert.equal(pick.length, 1);
    assert.equal(pick[0].variantId, v1.variantId);
    assert.equal(pick[0].available, 10);
    await failsWith(orders.create(make([{ materialId: ec.id, quantity: 11, unitPrice: 100 }]), actor, key()), 'INSUFFICIENT_STOCK');

    // the browser cannot choose the variant
    const order = await create(make([{ materialId: ec.id, quantity: 3, unitPrice: 100, variantId: v2.variantId }]));
    assert.equal(order.sycdCode, sycd);
    assert.equal(order.lines[0].variantId, v1.variantId);
    assert.equal(await balance(ec.materialCode, v1.variantId), 7);
    assert.equal(await balance(ec.materialCode, v2.variantId), 5);

    // changing the quantity moves only the difference on the same variant; the SYCD cannot change
    const changed = await orders.update(order.id, { ...make([{ materialId: ec.id, quantity: 4, unitPrice: 100 }]), version: order.version }, actor);
    assert.equal(await balance(ec.materialCode, v1.variantId), 6);
    await failsWith(orders.update(order.id, { ...make([{ materialId: ec.id, quantity: 4, unitPrice: 100 }], { sycdCode: 'OTHER1' }), version: changed.version }, actor), 'VALIDATION');

    const cancelled = await orders.cancel(order.id, 'test', actor);
    assert.equal(cancelled.status, 'Cancelled');
    assert.equal(await balance(ec.materialCode, v1.variantId), 10);
    assert.equal(await balance(ec.materialCode, v2.variantId), 5);
    const posted = (await db.collection('Stock_Entry').where('refId', '==', order.id).get()).docs.map((doc) => doc.data());
    assert.ok(posted.length >= 3 && posted.every((row) => row.variantId === v1.variantId));

    // an old order (no sycdCode, no variantId anywhere) behaves exactly as before
    const second = await create(make([{ materialId: ec.id, quantity: 2, unitPrice: 100 }]));
    const orderRef = db.collection('sales_orders').doc(second.id);
    await orderRef.update({ sycdCode: admin.firestore.FieldValue.delete(), lines: second.lines.map(({ variantId, ...line }) => line) });
    const rows = await db.collection('Stock_Entry').where('refId', '==', second.id).get();
    await Promise.all(rows.docs.map((doc) => doc.ref.update({ variantId: admin.firestore.FieldValue.delete() })));

    const old = await orders.update(second.id, { ...make([{ materialId: ec.id, quantity: 3, unitPrice: 100 }], { sycdCode: undefined }), version: second.version }, actor);
    assert.equal(old.sycdCode, undefined);
    assert.equal(old.lines[0].variantId, undefined);
    await orders.cancel(second.id, 'test', actor);
    const oldRows = (await db.collection('Stock_Entry').where('refId', '==', second.id).get()).docs.map((doc) => doc.data());
    assert.ok(oldRows.length >= 3 && oldRows.every((row) => row.variantId === undefined));
    assert.equal((await orders.listSellableMaterials()).some((item) => item.materialCode === ecOther.materialCode), true); // old unfiltered picker
  });
}
