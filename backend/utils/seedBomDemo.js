// Local testing only: adds demo BOM data (SYCD839/840/841, EC variants, opening stock) to the Firebase EMULATOR.
// Refuses to run unless the Firestore emulator host is set and the project id is demo-*, so it can never touch live
// data. It never wipes anything and is safe to run repeatedly (existing items are found, not duplicated).
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 GCLOUD_PROJECT=demo-magizh node utils/seedBomDemo.js
if (!process.env.FIRESTORE_EMULATOR_HOST || !(process.env.GCLOUD_PROJECT || '').startsWith('demo-')) {
  console.error('Refusing to run: set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* first.');
  process.exit(1);
}

const { db } = require('../config/firebase');
const masterService = require('../services/masterService');
const stockEntryService = require('../services/stockEntryService');
const BomVariantService = require('../services/BomVariantService');
const BomProductService = require('../services/BomProductService');
const { signatureOf } = require('./bomValidation');

const ACTOR = { email: 'seed@demo', userId: 'seed' };
const STOCK_NOTE = 'BOM demo opening stock';
const variantService = new BomVariantService();
const productService = new BomProductService();

// [name, flow, class, category, unit, openingStock]
const MATERIALS = [
  ['Demo MS Sheet 2mm', 'BOM', 'A', 'Raw Metal', 'KG', 100],
  ['Demo Hex Bolt M8', 'BOM', 'B', 'Fasteners', 'EA', 500],
  ['Demo Copper Terminal Lug', 'BOM', 'C', 'Electrical', 'EA', 300],
  ['Demo Rubber Gasket', 'BOM', 'D', 'Rubber & Plastic', 'EA', 100],
  ['Demo Nylon Bush', 'BOM', 'D', 'Rubber & Plastic', 'EA', 40],
  ['Demo Powder Coat', 'BOM', 'D', 'Paint', 'KG', 20],
  ['EC27 Demo Enclosure', 'FIN', 'F', 'Enclosures', 'EA', 0],
  ['EC28 Demo Terminal Assembly', 'FIN', 'F', 'Assemblies', 'EA', 0],
  ['EC29 Demo Bracket Kit', 'FIN', 'F', 'Assemblies', 'EA', 0]
];

const findOrCreateMaterial = async ([name, flow, materialClass, category, unit]) => {
  const snapshot = await db.collection('Master_material').where('materialName', '==', name).get();
  const existing = snapshot.docs.map((doc) => doc.data()).find((row) => row.status !== 'archived' && row.materialFlow === flow);
  if (existing) return { material: existing, created: false };
  const created = await masterService.create({
    materialFlow: flow, class: materialClass, category, materialName: name, catNo: flow === 'FIN' ? '8537' : '7208', hsnCode: flow === 'FIN' ? '8537' : '7208',
    supplierName: '', supplierCode: '', cgst: '9', sgst: '9', igst: '', costPerItem: flow === 'FIN' ? '500' : '10', unit, createdBy: 'seed'
  });
  return { material: created, created: true };
};

const findOrCreateVariant = async (ecCode, label, lines) => {
  const signature = signatureOf(lines);
  const snapshot = await db.collection('bom_variants').where('ecCode', '==', ecCode).where('signature', '==', signature).get();
  const found = snapshot.docs.map((doc) => doc.data()).find((variant) => variant.status === 'active');
  if (found) return found;
  const labelTaken = (await db.collection('bom_variants').where('ecCode', '==', ecCode).get()).docs
    .some((doc) => doc.data().status === 'active' && String(doc.data().label).toLowerCase() === label.toLowerCase());
  return variantService.create({ ecCode, label: labelTaken ? `${label} (demo)` : label, lines }, ACTOR);
};

const addStockOnce = async (material, variantId, quantity) => {
  if (!quantity) return false;
  const rows = (await db.collection('Stock_Entry').where('materialCode', '==', material.materialCode).get()).docs.map((doc) => doc.data());
  if (rows.some((row) => row.refNote === STOCK_NOTE && (row.variantId || '') === (variantId || ''))) return false;
  await stockEntryService.createWithVariant({
    materialCode: material.materialCode, materialName: material.materialName, supplierCode: '', materialFlow: material.materialFlow,
    quantity, unit: material.unit || 'EA', entryType: 'Credit', createdBy: 'seed@demo', userFirstName: 'Seed', refNote: STOCK_NOTE
  }, variantId);
  return true;
};

(async () => {
  const code = {};
  let createdMaterials = 0;
  for (const row of MATERIALS) {
    const { material, created } = await findOrCreateMaterial(row);
    code[row[0]] = material;
    if (created) createdMaterials += 1;
  }
  const m = (name) => code[name];
  const raw = (name, qty) => ({ materialCode: m(name).materialCode, qtyPerUnit: qty });

  const ec27 = m('EC27 Demo Enclosure').materialCode;
  const ec28 = m('EC28 Demo Terminal Assembly').materialCode;
  const ec29 = m('EC29 Demo Bracket Kit').materialCode;

  const ec27v1 = await findOrCreateVariant(ec27, 'EC27 - Rev A', [raw('Demo MS Sheet 2mm', 1.5), raw('Demo Powder Coat', 0.1), raw('Demo Hex Bolt M8', 4)]);
  const ec28v1 = await findOrCreateVariant(ec28, 'EC28 - Rev A', [raw('Demo Hex Bolt M8', 4), raw('Demo Copper Terminal Lug', 2), raw('Demo Rubber Gasket', 1)]);
  const ec28v2 = await findOrCreateVariant(ec28, 'EC28 - Rev B', [raw('Demo Hex Bolt M8', 6), raw('Demo Copper Terminal Lug', 2), raw('Demo Nylon Bush', 2)]);
  const ec29v1 = await findOrCreateVariant(ec29, 'EC29 - Rev A', [raw('Demo MS Sheet 2mm', 0.5), raw('Demo Hex Bolt M8', 2)]);

  const products = [
    ['SYCD839', 'Demo Schneider Product 839', [[ec27, ec27v1, 1], [ec28, ec28v1, 2]]],
    ['SYCD840', 'Demo Schneider Product 840', [[ec28, ec28v2, 3], [ec29, ec29v1, 1]]],
    ['SYCD841', 'Demo Schneider Product 841', [[ec28, ec28v1, 1], [ec29, ec29v1, 2]]]
  ];
  let createdProducts = 0;
  for (const [sycdCode, name, lines] of products) {
    if ((await db.collection('bom_products').doc(sycdCode).get()).exists) continue;
    await productService.create({
      sycdCode, name, customer: 'Schneider',
      lines: lines.map(([ecCode, variant, qtyPerUnit]) => ({ ecCode, variantId: variant.variantId, qtyPerUnit }))
    }, ACTOR);
    createdProducts += 1;
  }

  let stockRows = 0;
  for (const row of MATERIALS) if (row[1] === 'BOM' && (await addStockOnce(m(row[0]), '', row[5]))) stockRows += 1;
  const ecStock = [[m('EC27 Demo Enclosure'), ec27v1, 3], [m('EC28 Demo Terminal Assembly'), ec28v1, 10], [m('EC28 Demo Terminal Assembly'), ec28v2, 5], [m('EC29 Demo Bracket Kit'), ec29v1, 20]];
  for (const [material, variant, quantity] of ecStock) if (await addStockOnce(material, variant.variantId, quantity)) stockRows += 1;

  console.log(`BOM demo ready (emulator only): ${createdMaterials} material(s), ${createdProducts} SYCD(s), ${stockRows} stock row(s) added.`);
  console.log(`EC28 = ${ec28}: ${ec28v1.variantId} (SYCD839 + SYCD841, shared) and ${ec28v2.variantId} (SYCD840).`);
})()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Failed:', err);
    process.exit(1);
  });
