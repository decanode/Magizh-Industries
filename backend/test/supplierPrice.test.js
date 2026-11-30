// Supplier price rules (pure) plus the service on the Firestore emulator (skips if the emulator is not set).
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { validatePriceInput, findConflicts, statusOf, currentBest, daysLeft } = require('../utils/supplierPrice');

test('validatePriceInput accepts a good record and rejects bad ones', () => {
  assert.equal(validatePriceInput({ price: '12.5', validFrom: '2026-01-01', validTo: '' }).errors.length, 0);
  assert.ok(validatePriceInput({ price: '-1', validFrom: '2026-01-01' }).errors.length);
  assert.ok(validatePriceInput({ price: '', validFrom: '2026-01-01' }).errors.length);
  assert.ok(validatePriceInput({ price: '1', validFrom: '2026-02-30' }).errors.length);
  assert.ok(validatePriceInput({ price: '1', validFrom: '2026-03-01', validTo: '2026-02-01' }).errors.length);
  assert.ok(validatePriceInput({ price: '1.23456', validFrom: '2026-03-01' }).errors.length);
});

test('same supplier cannot overlap; a different supplier can, unless both are preferred', () => {
  const a = { id: 'a', supplierId: 's1', supplierName: 'S1', validFrom: '2026-01-01', validTo: '2026-06-30', preferred: true, active: true };
  assert.equal(findConflicts({ id: 'n', supplierId: 's1', validFrom: '2026-06-30', validTo: '', preferred: false }, [a]).length, 1);
  assert.equal(findConflicts({ id: 'n', supplierId: 's1', validFrom: '2026-07-01', validTo: '', preferred: true }, [a]).length, 0);
  assert.equal(findConflicts({ id: 'n', supplierId: 's2', validFrom: '2026-03-01', validTo: '', preferred: false }, [a]).length, 0);
  assert.equal(findConflicts({ id: 'n', supplierId: 's2', validFrom: '2026-03-01', validTo: '', preferred: true }, [a]).length, 1);
  assert.equal(findConflicts({ id: 'n', supplierId: 's1', validFrom: '2026-03-01', validTo: '', preferred: true }, [{ ...a, active: false }]).length, 0);
});

test('status, days left and the best current price', () => {
  const today = '2026-05-10';
  assert.equal(statusOf({ validFrom: '2026-05-10', validTo: '' }, today), 'current');
  assert.equal(statusOf({ validFrom: '2026-05-11', validTo: '' }, today), 'upcoming');
  assert.equal(statusOf({ validFrom: '2026-01-01', validTo: '2026-05-09' }, today), 'expired');
  assert.equal(daysLeft({ validTo: '2026-05-15' }, today), 5);
  assert.equal(daysLeft({ validTo: '' }, today), null);
  const list = [
    { id: 1, price: 10, validFrom: '2026-01-01', validTo: '', preferred: false, active: true },
    { id: 2, price: 12, validFrom: '2026-01-01', validTo: '', preferred: true, active: true },
    { id: 3, price: 5, validFrom: '2026-06-01', validTo: '', preferred: false, active: true }
  ];
  assert.equal(currentBest(list, today).id, 2, 'preferred wins over cheaper');
  assert.equal(currentBest(list.slice(0, 1), today).id, 1);
  assert.equal(currentBest([list[2]], today), null, 'upcoming is not current');
});

const emulatorReady = Boolean(process.env.FIRESTORE_EMULATOR_HOST) && (process.env.GCLOUD_PROJECT || '').startsWith('demo-');

if (!emulatorReady) {
  test('supplier price service (needs the Firestore emulator)', { skip: 'set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* to run' }, () => {});
} else {
  const { db } = require('../config/firebase');
  const SupplierPriceService = require('../services/SupplierPriceService');
  const service = new SupplierPriceService();
  const actor = { email: 'test@example.com', userId: 'test' };
  const run = Math.random().toString(36).slice(2, 7).toUpperCase();
  const cleanup = [];
  const keep = (ref) => { cleanup.push(ref); return ref; };
  after(async () => { for (const ref of cleanup) await ref.delete().catch(() => {}); });

  test('create, overlap refusal, preferred sync to the material, update and deactivate', async () => {
    const materialRef = keep(db.collection('Master_material').doc());
    const materialCode = `SP${run}`;
    await materialRef.set({ materialCode, materialName: `Raw ${run}`, materialFlow: 'BOM', class: 'A', unit: 'KG', status: 'active' });
    const fin = keep(db.collection('Master_material').doc());
    await fin.set({ materialCode: `SF${run}`, materialName: 'Fin', materialFlow: 'FIN', class: 'F', unit: 'EA', status: 'active' });
    const s1 = keep(db.collection('suppliers').doc()); await s1.set({ code: '69991', name: `A ${run}` });
    const s2 = keep(db.collection('suppliers').doc()); await s2.set({ code: '69992', name: `B ${run}` });

    await assert.rejects(() => service.create({ supplierId: s1.id, materialCode: `SF${run}`, price: 1, validFrom: '2020-01-01' }, actor), /raw materials/);

    const first = await service.create({ supplierId: s1.id, materialCode, price: 10, validFrom: '2020-01-01', preferred: true }, actor);
    keep(db.collection('supplier_material_info').doc(first.id));
    assert.equal(first.status, 'current');
    let material = (await materialRef.get()).data();
    assert.equal(material.supplierNo, '69991', 'preferred supplier becomes the material main supplier');

    await assert.rejects(() => service.create({ supplierId: s1.id, materialCode, price: 11, validFrom: '2021-01-01' }, actor), /already has a price/);
    await assert.rejects(() => service.create({ supplierId: s2.id, materialCode, price: 9, validFrom: '2021-01-01', preferred: true }, actor), /already the preferred/);

    const second = await service.create({ supplierId: s2.id, materialCode, price: 9, validFrom: '2021-01-01', preferred: false }, actor);
    keep(db.collection('supplier_material_info').doc(second.id));
    const best = (await service.currentByMaterial()).get(materialCode);
    assert.equal(best.supplierNo, '69991', 'preferred beats cheaper');

    const changed = await service.update(second.id, { price: 8, validFrom: '2021-01-01', preferred: false }, actor);
    assert.equal(changed.price, 8);
    await service.deactivate(first.id, actor);
    const afterOff = (await service.currentByMaterial()).get(materialCode);
    assert.equal(afterOff.supplierNo, '69992', 'cheapest current when no preferred');
    await assert.rejects(() => service.update(first.id, { price: 1, validFrom: '2020-01-01' }, actor), /deactivated/);
    assert.equal((await service.list({ materialCode })).length, 1, 'inactive hidden by default');
  });
}
