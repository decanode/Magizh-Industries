// Emulator-only tests (skips otherwise) for the name-based BOM Excel upload: matching, auto-created materials with
// automatic numbers, validation, all-or-nothing commit and the old 7-column format. Cleans up everything it creates.
const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');

const emulatorReady =
  Boolean(process.env.FIRESTORE_EMULATOR_HOST) && (process.env.GCLOUD_PROJECT || '').startsWith('demo-');

if (!emulatorReady) {
  test('bom upload (needs the Firestore emulator)', { skip: 'set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* to run' }, () => {});
} else {
  const XLSX = require('xlsx');
  const { db } = require('../config/firebase');
  const BomUploadService = require('../services/BomUploadService');
  const { HEADERS, LEGACY_HEADERS } = require('../utils/bomUpload');

  const service = new BomUploadService();
  const actor = { email: 'test@example.com', userId: 'tester' };
  const run = Math.random().toString(36).slice(2, 7).toUpperCase();
  const name = (text) => `Zt${run} ${text}`;
  const created = { materialDocs: [], archiveDocs: [], sycds: [] };

  const toBase64 = (aoa) => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(aoa), 'BOM');
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }).toString('base64');
  };
  // r: shorthand row -> full 20-column row
  const row = (o) => [
    o.sycd || `ZT${run}1`, o.sname || 'Upload test', o.ecName ?? name('EC'), o.ecCode || '', o.label || 'Lbl A', o.ecQty ?? 2,
    o.rawName ?? name('Raw'), o.rawCode || '', o.rawQty ?? 1.5,
    o.cls ?? '', o.cat ?? '', o.catNo ?? '', o.hsn ?? '', o.supName ?? '', o.supCode ?? '', o.cgst ?? '', o.sgst ?? '', o.igst ?? '', o.cost ?? '', o.unit ?? ''
  ];
  const file = (rows) => ({ fileName: 'test.xlsx', fileBase64: toBase64([HEADERS, ...rows.map(row)]) });
  const newRaw = (extra = {}) => ({ cls: 'B', cat: 'Fasteners', catNo: 'X1', hsn: '7318', supName: 'Sup', supCode: '102', cgst: 9, sgst: 9, cost: 4.5, unit: 'EA', ...extra });

  const addMaterial = async (data, archive = false) => {
    const ref = db.collection(archive ? 'Material_Archive' : 'Master_material').doc();
    await ref.set({ materialName: '', catNo: '', status: 'active', unit: 'EA', createdAt: new Date().toISOString(), ...data });
    (archive ? created.archiveDocs : created.materialDocs).push(ref);
    return data.materialCode;
  };
  const maxCode = async (klass) => {
    let max = 0;
    for (const c of ['Master_material', 'Material_Archive']) {
      (await db.collection(c).where('class', '==', klass).get()).forEach((d) => { max = Math.max(max, parseInt(d.data().materialCode, 10) || 0); });
    }
    return max;
  };
  const byName = async (text) => (await db.collection('Master_material').where('materialName', '==', text).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const preview = (rows) => service.preview(file(rows));
  const commitOf = async (rows) => {
    const p = await preview(rows);
    assert.equal(p.valid, true, JSON.stringify(p.errors));
    return { p, result: await service.commit({ plan: p.plan }, actor) };
  };

  before(async () => {
    // existing master data used by the matching tests
    await addMaterial({ materialCode: `Z${run}E1`, materialFlow: 'FIN', class: 'F', category: 'X', materialName: name('Known EC') });
    await addMaterial({ materialCode: `Z${run}R1`, materialFlow: 'BOM', class: 'B', category: 'Fasteners', materialName: name('Known Raw'), supplierCode: '101', unit: 'KG' });
    await addMaterial({ materialCode: `Z${run}R2`, materialFlow: 'BOM', class: 'B', category: 'Fasteners', materialName: name('Twin Raw'), supplierCode: '101' });
    await addMaterial({ materialCode: `Z${run}R3`, materialFlow: 'BOM', class: 'B', category: 'Fasteners', materialName: name('Twin Raw'), supplierCode: '102' });
    await addMaterial({ materialCode: `Z${run}R4`, materialFlow: 'BOM', class: 'B', category: 'Fasteners', materialName: name('Gone Raw') }, true);
  });

  after(async () => {
    const del = async (snapshot) => Promise.all(snapshot.docs.map((d) => d.ref.delete()));
    // materials created by the uploads carry the run prefix in their name
    for (const c of ['Master_material']) {
      const snapshot = await db.collection(c).get();
      for (const d of snapshot.docs) {
        const data = d.data();
        if (String(data.materialName).startsWith(`Zt${run} `)) {
          await del(await db.collection('bom_variants').where('ecCode', '==', data.materialCode).get());
          await db.collection('bom_counters').doc(`variant-${data.materialCode}`).delete();
          await d.ref.delete();
        }
      }
    }
    await Promise.all([...created.materialDocs, ...created.archiveDocs].map((ref) => ref.delete()));
    for (const sycd of created.sycds) {
      await db.collection('bom_products').doc(sycd).delete();
      await del(await db.collection('bom_product_revisions').where('sycdCode', '==', sycd).get());
    }
  });

  test('template has the new header, two example rows and an instructions sheet', () => {
    const workbook = XLSX.read(service.template(), { type: 'buffer' });
    assert.deepEqual(workbook.SheetNames, ['BOM', 'Instructions']);
    const matrix = XLSX.utils.sheet_to_json(workbook.Sheets.BOM, { header: 1 });
    assert.deepEqual(matrix[0], HEADERS);
    assert.equal(matrix.length, 3);
    assert.equal(HEADERS.length, 20);
  });

  test('matching by name: case/space-insensitive, code checks, ambiguity, archived-only', async () => {
    const known = { ecName: `  ${name('known ec').toUpperCase()} `, rawName: name('Known  Raw') };
    const ok = await preview([known]);
    assert.equal(ok.valid, true, JSON.stringify(ok.errors));
    assert.equal(ok.plan.materials.length, 0);
    assert.deepEqual(ok.plan.matched.map((m) => m.materialCode).sort(), [`Z${run}E1`, `Z${run}R1`]);
    // sheet details differ from the stored raw -> warning, nothing overwritten
    const differing = await preview([{ ...known, ...newRaw({ cls: 'C', unit: 'EA' }) }]);
    assert.ok(differing.warnings.some((w) => /sheet details ignored/.test(w.message)));

    const twin = await preview([{ rawName: name('Twin Raw') }]);
    assert.match(twin.errors[0].message, /fill the Raw material Code column/);
    const twinWithSupplier = await preview([{ rawName: name('Twin Raw'), supCode: '102', ecName: name('Known EC') }]);
    assert.equal(twinWithSupplier.valid, true, JSON.stringify(twinWithSupplier.errors));
    assert.equal(twinWithSupplier.plan.matched.find((m) => m.role === 'RAW').materialCode, `Z${run}R3`);

    const archived = await preview([{ rawName: name('Gone Raw'), ecName: name('Known EC') }]);
    assert.match(archived.errors[0].message, /archived/);

    const wrongName = await preview([{ ecName: name('Known EC'), rawCode: `Z${run}R1`, rawName: 'Something else' }]);
    assert.match(wrongName.errors[0].message, /not "Something else"/);
    const wrongFlow = await preview([{ ecName: '', ecCode: `Z${run}R1`, rawName: name('Known Raw') }]);
    assert.match(wrongFlow.errors[0].message, /not a finished good/);
    const byCode = await preview([{ ecName: '', ecCode: `Z${run}E1`, rawName: '', rawCode: `Z${run}R1` }]);
    assert.equal(byCode.valid, true, JSON.stringify(byCode.errors));
  });

  test('validation of new raw materials and all-or-nothing', async () => {
    const check = async (extra) => (await preview([{ ecName: name('Known EC'), rawName: name('Bad Raw'), ...newRaw(extra) }])).errors.map((e) => e.message).join(' | ');
    assert.match(await check({ cls: 'E' }), /invalid for a raw material/);
    assert.match(await check({ cls: '' }), /Class is required/);
    assert.match(await check({ cat: '' }), /Category is required/);
    assert.match(await check({ cgst: 9, sgst: 6 }), /must be equal/);
    assert.match(await check({ igst: 18 }), /either IGST/);
    assert.match(await check({ cgst: 50, sgst: 50 }), /cannot be more than 28/);
    assert.match(await check({ cost: -2 }), /Cost per Item/);
    assert.match(await check({ supCode: '12345' }), /Supplier Code/);
    assert.match(await check({ hsn: 'ABCD' }), /HSN/);
    assert.equal(await check({ cgst: 9, sgst: '', unit: '' }), ''); // sgst mirrors cgst, unit defaults to EA

    // a good new raw next to a bad row: nothing at all is created
    const mixed = await preview([
      { ecName: name('Known EC'), rawName: name('Good New'), ...newRaw() },
      { ecName: name('Known EC'), rawName: name('Bad Row'), ...newRaw({ cls: 'Q' }) }
    ]);
    assert.equal(mixed.valid, false);
    assert.equal((await byName(name('Good New'))).length, 0);

    // a tampered plan is re-validated at commit and creates nothing
    const good = await preview([{ ecName: name('Known EC'), rawName: name('Tampered'), ...newRaw() }]);
    good.plan.materials[0].class = 'Z';
    await assert.rejects(service.commit({ plan: good.plan }, actor), (error) => error.code === 'VALIDATION');
    assert.equal((await byName(name('Tampered'))).length, 0);

    // rows describing the same new raw differently
    const conflict = await preview([
      { ecName: name('Known EC'), rawName: name('Same New'), ...newRaw() },
      { ecName: name('Known EC'), label: 'Lbl B', rawName: name('Same New'), ...newRaw({ cost: 9 }) }
    ]);
    assert.match(conflict.errors.map((e) => e.message).join(' '), /differently from row 2/);
  });

  test('creates EC + raws with automatic class-based numbers, once per material; second commit creates nothing', async () => {
    const maxB = await maxCode('B');
    const maxC = await maxCode('C');
    const maxF = await maxCode('F');
    const sycdA = `ZT${run}A`;
    const sycdB = `ZT${run}B`;
    created.sycds.push(sycdA, sycdB);
    const rows = [
      { sycd: sycdA, ecName: name('New EC'), rawName: name('New Bolt'), ...newRaw() },
      { sycd: sycdA, ecName: name('New EC'), rawName: name('New Lug'), ...newRaw({ cls: 'C', cat: 'Electrical', supCode: '', cgst: '', sgst: '', igst: 18 }) },
      // same new raw again in another SYCD with the details left blank: still one material
      { sycd: sycdB, ecName: name('New EC'), rawName: name('New Bolt'), label: 'Lbl A', rawQty: 1.5 },
      { sycd: sycdB, ecName: name('New EC'), rawName: name('New Lug'), label: 'Lbl A', rawQty: 1.5 }
    ].map((r) => ({ ...r, rawQty: r.rawName.endsWith('Lug') ? 3 : 1.5 }));

    const first = await preview(rows);
    assert.equal(first.valid, true, JSON.stringify(first.errors));
    assert.equal(first.plan.materials.length, 3);
    assert.ok(first.plan.materials.every((m) => m.codeAssignment === 'on save' && m.action === 'create'));
    assert.ok(first.warnings.some((w) => /created with minimal details/.test(w.message)));
    assert.equal(first.plan.variants.length, 1); // same EC + same raws -> one variant shared by both SYCDs

    const result = await service.commit({ plan: first.plan }, actor);
    assert.deepEqual(result.created, { products: 2, variants: 1, materials: 3 });
    const codes = Object.fromEntries(result.materials.map((m) => [m.materialName, m.materialCode]));
    assert.equal(codes[name('New EC')], String(maxF ? maxF + 1 : 50001));
    assert.equal(codes[name('New Bolt')], String(maxB ? maxB + 1 : 20001));
    assert.equal(codes[name('New Lug')], String(maxC ? maxC + 1 : 30001));

    const [ec] = await byName(name('New EC'));
    assert.deepEqual(
      { class: ec.class, category: ec.category, unit: ec.unit, materialFlow: ec.materialFlow, status: ec.status, supplierCode: ec.supplierCode, cgst: ec.cgst },
      { class: 'F', category: 'Finished Goods', unit: 'EA', materialFlow: 'FIN', status: 'active', supplierCode: '', cgst: '' }
    );
    const [bolt] = await byName(name('New Bolt'));
    assert.deepEqual(Object.keys(bolt).filter((k) => k !== 'id').sort(), ['catNo', 'category', 'cgst', 'class', 'costPerItem', 'createdAt', 'createdBy', 'hsnCode', 'igst', 'materialCode', 'materialFlow', 'materialName', 'sgst', 'status', 'supplierCode', 'supplierName', 'unit', 'updatedAt'].sort());
    assert.equal(bolt.createdBy, 'tester');
    assert.equal(bolt.sgst, '9');
    assert.equal(bolt.costPerItem, '4.5');
    const variant = (await db.collection('bom_variants').where('ecCode', '==', ec.materialCode).get()).docs.map((d) => d.data());
    assert.equal(variant.length, 1);
    assert.deepEqual(variant[0].lines.map((l) => l.materialCode).sort(), [bolt.materialCode, codes[name('New Lug')]].sort());

    // the same file again: everything is matched, nothing new is created, SYCDs get revision 2
    const again = await preview(rows);
    assert.equal(again.valid, true, JSON.stringify(again.errors));
    assert.equal(again.plan.materials.length, 0);
    assert.equal(again.plan.matched.length, 3);
    const second = await service.commit({ plan: again.plan }, actor);
    assert.deepEqual(second.created, { products: 0, variants: 0, materials: 0 });
    assert.deepEqual(second.updated, { products: 2, variants: 0 });
    assert.equal((await byName(name('New Bolt'))).length, 1);

    // someone creates a material with a planned name between preview and commit: the commit uses it
    const racing = await preview([{ sycd: sycdA, ecName: name('New EC'), label: 'Lbl Z', rawName: name('Race Raw'), ...newRaw() }]);
    assert.equal(racing.valid, true, JSON.stringify(racing.errors));
    assert.equal(racing.plan.materials.length, 1);
    await addMaterial({ materialCode: `Z${run}R9`, materialFlow: 'BOM', class: 'B', category: 'Fasteners', materialName: name('Race Raw') });
    const raced = await service.commit({ plan: racing.plan }, actor);
    assert.equal(raced.created.materials, 0);
    assert.equal((await byName(name('Race Raw'))).length, 1);
  });

  test('old 7-column files (codes only) still work', async () => {
    const sycd = `ZT${run}L`;
    created.sycds.push(sycd);
    const aoa = [LEGACY_HEADERS, [sycd, 'Legacy', `Z${run}E1`, 'Old A', 1, `Z${run}R1`, 2], [sycd, 'Legacy', `Z${run}E1`, 'Old A', 1, `Z${run}R2`.replace('R2', 'R3'), 1]];
    const p = await service.preview({ fileName: 'old.xlsx', fileBase64: toBase64(aoa) });
    assert.equal(p.valid, true, JSON.stringify(p.errors));
    const result = await service.commit({ plan: p.plan }, actor);
    assert.deepEqual(result.created, { products: 1, variants: 1, materials: 0 });
    assert.deepEqual(result.materials, []);

    const unknown = await service.preview({ fileName: 'old.xlsx', fileBase64: toBase64([LEGACY_HEADERS, [sycd, 'Legacy', 'NOPE1', 'A', 1, `Z${run}R1`, 1]]) });
    assert.match(unknown.errors[0].message, /does not exist/);
  });
}
