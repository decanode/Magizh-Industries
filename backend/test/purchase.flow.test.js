// Purchase flow end to end on the Firestore emulator: order -> receipt (stock) -> invoice -> accounting -> complete.
const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');

const emulatorReady = Boolean(process.env.FIRESTORE_EMULATOR_HOST) && (process.env.GCLOUD_PROJECT || '').startsWith('demo-');

if (!emulatorReady) {
  test('purchase flow (needs the Firestore emulator)', { skip: 'set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* to run' }, () => {});
} else {
  const { db } = require('../config/firebase');
  const { financialYearOf } = require('../utils/documentNumber');
  const PurchaseOrderService = require('../services/PurchaseOrderService');
  const PurchaseReceiptService = require('../services/PurchaseReceiptService');
  const PurchaseInvoiceService = require('../services/PurchaseInvoiceService');
  const AccountingService = require('../services/AccountingService');
  const { buildEntries } = require('../services/AccountingService');

  const orders = new PurchaseOrderService();
  const receipts = new PurchaseReceiptService();
  const invoices = new PurchaseInvoiceService();
  const accounting = new AccountingService();
  const actor = { email: 'test@example.com', firstName: 'Test' };
  const run = Math.random().toString(36).slice(2, 7).toUpperCase();
  const fy = financialYearOf();
  const counterRefs = ['PO', 'GRN', 'PI', 'AD'].map((type) => db.collection('counters').doc(`${type}-${fy}`));
  let countersBefore;
  const cleanup = [];
  const keep = (ref) => { cleanup.push(ref); return ref; };
  const key = () => `ptest-${run}-${Math.random().toString(36).slice(2)}`;
  let supplier; let m1; let m2; let m3;

  const stockOf = async (code) => {
    const rows = await db.collection('Stock_Entry').where('materialCode', '==', code).get();
    return rows.docs.reduce((sum, d) => sum + (d.data().entryType === 'Credit' ? 1 : -1) * Number(d.data().quantity), 0);
  };

  before(async () => {
    countersBefore = await Promise.all(counterRefs.map((ref) => ref.get()));
    supplier = keep(db.collection('suppliers').doc());
    await supplier.set({ code: '69971', name: `Sup ${run}`, state: 'Tamil Nadu', address: '1 Test Road', city: 'Chennai', pincode: '600001', gstin: '33AABCS1234F1ZS', paymentTermsDays: 30 });
    const mat = async (suffix, extra = {}) => {
      const ref = keep(db.collection('Master_material').doc());
      await ref.set({ materialCode: `PF${run}${suffix}`, materialName: `Raw ${suffix} ${run}`, materialFlow: 'BOM', class: 'A', unit: 'EA', status: 'active', cgst: '9', sgst: '9', igst: '', catNo: `C${suffix}`, ...extra });
      return { id: ref.id, code: `PF${run}${suffix}` };
    };
    m1 = await mat('1');
    m2 = await mat('2', { supplierId: supplier.id }); // linked through the material master only
    m3 = await mat('3');                              // not linked to the supplier
    const price = keep(db.collection('supplier_material_info').doc());
    await price.set({ supplierId: supplier.id, supplierNo: '69971', supplierName: `Sup ${run}`, materialCode: m1.code, price: 10, validFrom: '2020-01-01', validTo: '', preferred: false, active: true });
  });

  after(async () => {
    for (const ref of cleanup) await ref.delete().catch(() => {});
    const trail = ['purchase_orders', 'purchase_receipts', 'purchase_invoices', 'accounting_documents'];
    for (const name of trail) {
      const snap = await db.collection(name).where('supplierId', '==', supplier.id).get();
      for (const d of snap.docs) await d.ref.delete();
    }
    const rows = await db.collection('Stock_Entry').where('supplierCode', '==', '69971').get();
    for (const d of rows.docs) await d.ref.delete();
    const requests = await db.collection('Request_tracking').get();
    for (const d of requests.docs) if (d.id.includes(`ptest-${run}`)) await d.ref.delete();
    for (let i = 0; i < counterRefs.length; i += 1) {
      if (countersBefore[i].exists) await counterRefs[i].set(countersBefore[i].data()); else await counterRefs[i].delete();
    }
  });

  test('only materials linked to the supplier can be ordered', async () => {
    const list = await orders.supplierMaterials(supplier.id);
    assert.deepEqual(list.map((item) => item.materialCode).sort(), [m1.code, m2.code].sort());
    assert.equal(list.find((item) => item.materialCode === m1.code).unitPrice, 10);
    await assert.rejects(
      () => orders.create({ supplierId: supplier.id, lines: [{ materialId: m3.id, quantity: 5, unitPrice: 1 }] }, actor, key()),
      /is not supplied by/
    );
  });

  test('full flow: order, receipts into stock, invoices, accounting documents, complete', async () => {
    const order = await orders.create({
      supplierId: supplier.id,
      lines: [{ materialId: m1.id, quantity: 100, unitPrice: 10 }, { materialId: m2.id, quantity: 50, unitPrice: 20 }]
    }, actor, key());
    assert.match(order.poNumber, /^MI\/PO-\d{4}\/\d\d-\d\d$/);
    assert.equal(order.status, 'Open');
    assert.equal(order.taxType, 'INTRA');
    assert.equal(order.totals.subtotal, 2000);
    assert.equal(order.totals.grandTotal, 2360);
    assert.equal(await stockOf(m1.code), 0, 'ordering does not move stock');

    // first receipt: 60 of line 1
    const r1 = await receipts.create(order.id, { supplierDcNumber: 'DC-1', lines: [{ lineNo: 1, quantity: 60 }] }, actor, key());
    assert.equal(await stockOf(m1.code), 60);
    assert.equal((await orders.getById(order.id)).status, 'In Receipt');
    await assert.rejects(() => receipts.create(order.id, { supplierDcNumber: 'DC-2', lines: [{ lineNo: 1, quantity: 41 }] }, actor, key()), /More than the open quantity/);
    await assert.rejects(() => receipts.create(order.id, { supplierDcNumber: 'dc-1', lines: [{ lineNo: 1, quantity: 1 }] }, actor, key()), /already been received/);

    // second receipt: the rest
    const r2 = await receipts.create(order.id, { supplierDcNumber: 'DC-2', lines: [{ lineNo: 1, quantity: 40 }, { lineNo: 2, quantity: 50 }] }, actor, key());
    assert.equal(await stockOf(m1.code), 100);
    assert.equal(await stockOf(m2.code), 50);
    assert.equal((await orders.getById(order.id)).status, 'Received');

    // invoices
    await assert.rejects(() => invoices.createFromReceipt(r1.id, { supplierInvoiceNumber: '' }, actor, key()), /invoice number/);
    const i1 = await invoices.createFromReceipt(r1.id, { supplierInvoiceNumber: 'SI-1', unitPriceNote: 'x', lines: [{ poLineNo: 1, unitPrice: 10.5 }] }, actor, key());
    assert.equal(i1.totals.subtotal, 630, 'the supplier billed 10.50 for 60 units');
    await assert.rejects(() => invoices.createFromReceipt(r1.id, { supplierInvoiceNumber: 'SI-1B' }, actor, key()), /already has invoice/);
    await assert.rejects(() => invoices.createFromReceipt(r2.id, { supplierInvoiceNumber: 'si-1' }, actor, key()), /already been recorded/);
    await assert.rejects(() => receipts.cancel(r1.id, 'oops', actor), /has been invoiced/);
    const i2 = await invoices.createFromReceipt(r2.id, { supplierInvoiceNumber: 'SI-2' }, actor, key());
    assert.equal((await orders.getById(order.id)).status, 'Invoiced');

    // accounting
    const a1 = await accounting.createFromInvoice(i1.id, {}, actor, key());
    assert.equal(a1.totals.debit, a1.totals.credit);
    assert.deepEqual(a1.entries.map((e) => e.side + e.code), ['Dr5100', 'Dr1410', 'Dr1411', 'Cr2100']);
    await assert.rejects(() => accounting.createFromInvoice(i1.id, {}, actor, key()), /already has accounting document/);
    await assert.rejects(() => invoices.cancel(i1.id, 'x', actor), /Cancel it first/);
    assert.equal((await orders.getById(order.id)).status, 'Invoiced');
    const a2 = await accounting.createFromInvoice(i2.id, {}, actor, key());
    assert.equal((await orders.getById(order.id)).status, 'Complete');
    assert.equal((await invoices.getById(i2.id)).status, 'Accounted');

    // reverse one accounting document: the order is no longer complete
    await accounting.cancel(a2.id, 'wrong posting', actor);
    assert.equal((await orders.getById(order.id)).status, 'Invoiced');
    assert.equal((await invoices.getById(i2.id)).status, 'Issued');
  });

  test('accounting entries always balance', () => {
    const { entries, totals } = buildEntries({ supplier: { name: 'S' }, supplierInvoiceNumber: 'X', totals: { subtotal: 1875, cgst: 84.38, sgst: 84.38, igst: 0, grandTotal: 2043.76 } });
    assert.equal(entries.length, 4);
    assert.equal(totals.debit, 2043.76);
    assert.equal(totals.credit, 2043.76);
    const inter = buildEntries({ supplier: { name: 'S' }, supplierInvoiceNumber: 'X', totals: { subtotal: 100, cgst: 0, sgst: 0, igst: 18, grandTotal: 118 } });
    assert.deepEqual(inter.entries.map((e) => e.code), ['5100', '1412', '2100']);
  });

  test('cancel a receipt only while its stock is still there; cancel an untouched order; close a partial order', async () => {
    const order = await orders.create({ supplierId: supplier.id, lines: [{ materialId: m1.id, quantity: 20, unitPrice: 10 }] }, actor, key());
    const before = await stockOf(m1.code);
    const receipt = await receipts.create(order.id, { supplierDcNumber: 'DC-9', lines: [{ lineNo: 1, quantity: 5 }] }, actor, key());
    // someone uses the stock
    const used = keep(db.collection('Stock_Entry').doc());
    await used.set({ materialCode: m1.code, materialName: 'x', supplierCode: '69971', materialFlow: 'BOM', quantity: before + 5, unit: 'EA', entryType: 'Debit', createdAt: new Date().toISOString() });
    await assert.rejects(() => receipts.cancel(receipt.id, 'mistake', actor), /already been used/);
    await used.delete();
    await receipts.cancel(receipt.id, 'mistake', actor);
    assert.equal(await stockOf(m1.code), before);
    assert.equal((await orders.getById(order.id)).status, 'Open');

    // receive 5 of 20 and close the rest
    await receipts.create(order.id, { supplierDcNumber: 'DC-10', lines: [{ lineNo: 1, quantity: 5 }] }, actor, key());
    await assert.rejects(() => orders.cancel(order.id, 'no', actor), /already been received/);
    const closed = await orders.closeBalance(order.id, 'supplier cannot supply the rest', actor);
    assert.equal(closed.status, 'Received');
    assert.equal(closed.lines[0].quantity, 5);

    const untouched = await orders.create({ supplierId: supplier.id, lines: [{ materialId: m2.id, quantity: 3, unitPrice: 2 }] }, actor, key());
    assert.equal((await orders.cancel(untouched.id, 'not needed', actor)).status, 'Cancelled');
    await assert.rejects(() => receipts.create(untouched.id, { supplierDcNumber: 'DC-11', lines: [{ lineNo: 1, quantity: 1 }] }, actor, key()), /nothing left to receive/);
  });
}
