// Local testing only: adds demo supplier prices (for every raw material used in a BOM variant) and customer prices
// (for every Final Material in a BOM variant) to the Firebase EMULATOR. Skips anything that already has a price.
// Refuses to run unless the Firestore emulator host is set and the project id is demo-*.
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 GCLOUD_PROJECT=demo-magizh node utils/seedPrices.js
if (!process.env.FIRESTORE_EMULATOR_HOST || !(process.env.GCLOUD_PROJECT || '').startsWith('demo-')) {
  console.error('Refusing to run: set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* first.');
  process.exit(1);
}

const { db } = require('../config/firebase');
const SupplierPriceService = require('../services/SupplierPriceService');
const CustomerPriceService = require('../services/CustomerPriceService');
const { unitCostOf } = require('../utils/relationships');

const actor = { email: 'seed', userId: 'seed' };
const sorted = (docs) => docs.sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));

(async () => {
  const [supplierDocs, customerDocs, variantDocs, supplierPrices, customerPrices] = await Promise.all([
    db.collection('suppliers').get(), db.collection('customers').get(), db.collection('bom_variants').get(),
    db.collection('supplier_material_info').get(), db.collection('customer_material_prices').get()
  ]);
  const suppliers = sorted(supplierDocs.docs.map((d) => ({ id: d.id, ...d.data() })));
  const customers = sorted(customerDocs.docs.map((d) => ({ id: d.id, ...d.data() })));
  const variants = variantDocs.docs.map((d) => d.data()).filter((v) => v.status === 'active');
  if (!suppliers.length || !customers.length || !variants.length) {
    console.log('Need suppliers, customers and BOM variants first (run seed:bom and seedSuppliers).');
    process.exit(0);
  }

  const supplierService = new SupplierPriceService();
  const customerService = new CustomerPriceService();
  const priced = new Set(supplierPrices.docs.filter((d) => d.data().active !== false).map((d) => d.data().materialCode));
  const pricesByCode = new Map();
  supplierPrices.docs.forEach((d) => { if (d.data().active !== false) pricesByCode.set(d.data().materialCode, d.data().price); });

  // one preferred supplier per raw material, spread over the suppliers; price from a repeatable pattern
  const rawCodes = [...new Set(variants.flatMap((v) => v.lines.map((l) => String(l.materialCode))))].sort();
  let index = 0;
  for (const code of rawCodes) {
    index += 1;
    if (priced.has(code)) continue;
    const supplier = suppliers[(index - 1) % suppliers.length];
    const price = Math.round((20 + ((index * 37) % 180) + ((index * 13) % 100) / 100) * 100) / 100;
    await supplierService.create({ supplierId: supplier.id, materialCode: code, supplierMaterialNo: `S-${code}`, price, validFrom: '2026-01-01', preferred: true }, actor);
    pricesByCode.set(code, price);
    console.log(`Supplier price: ${code} @ ${price} from ${supplier.code} ${supplier.name}`);
  }

  // customer price = material cost + 30%, rounded, with a 5% discount on the list price
  const customerHas = new Set(customerPrices.docs.filter((d) => d.data().active !== false).map((d) => `${d.data().customerId}|${d.data().materialCode}`));
  const doneEc = new Set();
  for (const variant of variants.sort((a, b) => (a.variantNo || 0) - (b.variantNo || 0))) {
    if (doneEc.has(variant.ecCode)) continue;
    doneEc.add(variant.ecCode);
    const customer = customers[0];
    if (customerHas.has(`${customer.id}|${variant.ecCode}`)) continue;
    const { cost } = unitCostOf(variant.lines, pricesByCode);
    if (!cost) continue;
    const price = Math.round(cost * 1.3 / 0.95 * 100) / 100;
    await customerService.create({ customerId: customer.id, materialCode: variant.ecCode, customerMaterialNo: `C-${variant.ecCode}`, price, discountPct: 5, validFrom: '2026-01-01' }, actor);
    console.log(`Customer price: ${variant.ecCode} @ ${price} (-5%) for ${customer.code} ${customer.name}; material cost ${cost}`);
  }
  process.exit(0);
})().catch((error) => { console.error(error); process.exit(1); });
