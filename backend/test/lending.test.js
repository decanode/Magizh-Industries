// Returnable (lending) delivery notes on the Firestore emulator: issue, return, settle, cancel.
const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');

const emulatorReady = Boolean(process.env.FIRESTORE_EMULATOR_HOST) && (process.env.GCLOUD_PROJECT || '').startsWith('demo-');

if (!emulatorReady) {
  test('lending (needs the Firestore emulator)', { skip: 'set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* to run' }, () => {});
} else {
  const { db } = require('../config/firebase');
  const { financialYearOf } = require('../utils/documentNumber');
  const LendingService = require('../services/LendingService');

  const service = new LendingService();
  const actor = { email: 'test@example.com', firstName: 'Test' };
  const run = Math.random().toString(36).slice(2, 7).toUpperCase();
  const counterRef = db.collection('counters').doc(`LN-${financialYearOf()}`);
  let counterBefore;
  const cleanup = [];
  const keep = (ref) => { cleanup.push(ref); return ref; };
  const key = () => `ltest-${run}-${Math.random().toString(36).slice(2)}`;
  let customer; let supplier; let m1; let m2; let finished;

  const stockOf = async (code) => {
    const rows = await db.collection('Stock_Entry').where('materialCode', '==', code).get();
    return rows.docs.reduce((sum, d) => sum + (d.data().entryType === 'Credit' ? 1 : -1) * Number(d.data().quantity), 0);
  };
  const addStock = async (code, quantity) => {
    const ref = keep(db.collection('Stock_Entry').doc());
    await ref.set({ materialCode: code, materialName: 'x', supplierCode: `LT${run}`, materialFlow: 'BOM', quantity, unit: 'EA', entryType: 'Credit', createdAt: new Date().toISOString() });
  };

  before(async () => {
    counterBefore = await counterRef.get();
    customer = keep(db.collection('customers').doc());
    await customer.set({ code: '59961', name: `Borrower ${run}`, state: 'Tamil Nadu', address: '1 Test Road', city: 'Coimbatore', pincode: '641001', gstin: '33AABCS1234F1ZS' });
    supplier = keep(db.collection('suppliers').doc());
    await supplier.set({ code: '69961', name: `Supplier ${run}`, state: 'Tamil Nadu' });
    const mat = async (suffix, flow = 'BOM') => {
      const ref = keep(db.collection('Master_material').doc());
      await ref.set({ materialCode: `LT${run}${suffix}`, materialName: `Lend ${suffix} ${run}`, materialFlow: flow, class: 'A', unit: 'EA', status: 'active' });
      return { id: ref.id, code: `LT${run}${suffix}` };
    };
    m1 = await mat('1');
    m2 = await mat('2');
    finished = await mat('F', 'FIN');
    await addStock(m1.code, 10);
    await addStock(m2.code, 4);
  });

  after(async () => {
    for (const ref of cleanup) await ref.delete().catch(() => {});
    for (const name of ['lending_notes']) {
      const snap = await db.collection(name).where('partyId', 'in', [customer.id, supplier.id]).get();
      for (const d of snap.docs) await d.ref.delete();
    }
    const rows = await db.collection('Stock_Entry').where('refType', '==', 'Lending').get();
    for (const d of rows.docs) if (String(d.data().materialCode).startsWith(`LT${run}`)) await d.ref.delete();
    const requests = await db.collection('Request_tracking').get();
    for (const d of requests.docs) if (d.id.includes(`ltest-${run}`)) await d.ref.delete();
    if (counterBefore.exists) await counterRef.set(counterBefore.data()); else await counterRef.delete();
  });

  test('issue takes stock out; short stock, raw-material rule and duplicate lines are refused', async () => {
    await assert.rejects(() => service.create({ partyType: 'customer', partyId: customer.id, lines: [{ materialId: m1.id, quantity: 11 }] }, actor, key()), /Not enough stock/);
    assert.equal(await stockOf(m1.code), 10, 'nothing was written');
    await assert.rejects(() => service.create({ partyType: 'customer', partyId: customer.id, lines: [{ materialId: finished.id, quantity: 1 }] }, actor, key()), /only active raw materials/);
    await assert.rejects(() => service.create({ partyType: 'customer', partyId: customer.id, lines: [{ materialId: m1.id, quantity: 1 }, { materialId: m1.id, quantity: 2 }] }, actor, key()), /added twice/);
    await assert.rejects(() => service.create({ partyType: 'nobody', partyId: customer.id, lines: [{ materialId: m1.id, quantity: 1 }] }, actor, key()), /customer or a supplier/);

    const requestKey = key();
    const note = await service.create({ partyType: 'customer', partyId: customer.id, lines: [{ materialId: m1.id, quantity: 6 }, { materialId: m2.id, quantity: 4 }], expectedReturnDate: '2099-01-01' }, actor, requestKey);
    assert.match(note.lnNumber, /^MI\/LN-\d{4}\/\d\d-\d\d$/);
    assert.equal(note.status, 'Issued');
    assert.equal(await stockOf(m1.code), 4);
    assert.equal(await stockOf(m2.code), 0);
    const replay = await service.create({ partyType: 'customer', partyId: customer.id, lines: [{ materialId: m1.id, quantity: 6 }, { materialId: m2.id, quantity: 4 }] }, actor, requestKey);
    assert.equal(replay.id, note.id, 'a repeated request does not lend twice');
    assert.equal(await stockOf(m1.code), 4);

    // return in two parts; the second closes the note
    await assert.rejects(() => service.recordReturn(note.id, { version: 1, lines: [{ lineNo: 1, quantity: 7 }] }, actor), /More than the outstanding/);
    const part = await service.recordReturn(note.id, { version: 1, lines: [{ lineNo: 1, quantity: 2 }] }, actor);
    assert.equal(part.status, 'Partly returned');
    assert.equal(await stockOf(m1.code), 6);
    await assert.rejects(() => service.cancel(note.id, 'x', actor), /already been returned/);
    await assert.rejects(() => service.recordReturn(note.id, { version: 1, lines: [{ lineNo: 1, quantity: 1 }] }, actor), /changed by someone else/);
    const out = (await service.outstanding()).filter((row) => row.noteId === note.id);
    assert.deepEqual(out.map((row) => [row.materialCode, row.outstanding]).sort(), [[m1.code, 4], [m2.code, 4]].sort());

    await service.recordReturn(note.id, { version: part.version, lines: [{ lineNo: 1, quantity: 4 }, { lineNo: 2, quantity: 4 }] }, actor);
    const closed = await service.getById(note.id);
    assert.equal(closed.status, 'Closed');
    assert.equal(await stockOf(m1.code), 10);
    assert.equal(await stockOf(m2.code), 4);
    await assert.rejects(() => service.settle(note.id, 'x', actor), /nothing left to settle/);
  });

  test('settling a balance closes the note without moving stock; cancel gives the stock back', async () => {
    const note = await service.create({ partyType: 'supplier', partyId: supplier.id, lines: [{ materialId: m1.id, quantity: 5 }] }, actor, key());
    assert.equal(await stockOf(m1.code), 5);
    const part = await service.recordReturn(note.id, { version: 1, lines: [{ lineNo: 1, quantity: 1 }] }, actor);
    await assert.rejects(() => service.settle(note.id, '', actor), /reason is required/);
    const settled = await service.settle(note.id, 'Borrower paid for the balance', actor);
    assert.equal(settled.status, 'Closed');
    assert.equal(settled.lines[0].settledQty, 4);
    assert.equal(await stockOf(m1.code), 6, 'settling does not move stock');
    assert.ok(part);

    const second = await service.create({ partyType: 'customer', partyId: customer.id, lines: [{ materialId: m1.id, quantity: 3 }] }, actor, key());
    assert.equal(await stockOf(m1.code), 3);
    const cancelled = await service.cancel(second.id, 'Entered by mistake', actor);
    assert.equal(cancelled.status, 'Cancelled');
    assert.equal(await stockOf(m1.code), 6);
    await assert.rejects(() => service.cancel(second.id, 'again', actor), /already cancelled/);
  });

  test('overdue is flagged only for open notes past the expected return date', async () => {
    const note = await service.create({ partyType: 'customer', partyId: customer.id, issueDate: '2026-01-01', expectedReturnDate: '2026-01-10', lines: [{ materialId: m2.id, quantity: 1 }] }, actor, key());
    const loaded = await service.getById(note.id);
    assert.equal(loaded.overdue, true);
    assert.ok(loaded.daysOverdue > 0);
    const listed = (await service.list({ status: 'Overdue' })).filter((entry) => entry.id === note.id);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].outstanding, 1);
    await service.cancel(note.id, 'test cleanup', actor);
    assert.equal((await service.getById(note.id)).overdue, false, 'a cancelled note is never overdue');
  });
}
