// Local testing only: adds a few demo suppliers to the Firebase EMULATOR (skips any name that already exists).
// Refuses to run unless the Firestore emulator host is set and the project id is demo-*.
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 GCLOUD_PROJECT=demo-magizh node utils/seedSuppliers.js
if (!process.env.FIRESTORE_EMULATOR_HOST || !(process.env.GCLOUD_PROJECT || '').startsWith('demo-')) {
  console.error('Refusing to run: set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* first.');
  process.exit(1);
}

const PartyService = require('../services/PartyService');

const SUPPLIERS = [
  { name: 'Demo Steel Traders', contactPerson: 'Ravi Kumar', phone: '9840011111', email: 'steel@example.com', gstin: '33AABCS1234F1ZP', address: '12 Industrial Estate', city: 'Chennai', state: 'Tamil Nadu', pincode: '600032', paymentTermsDays: 30 },
  { name: 'Demo Fasteners Pvt Ltd', contactPerson: 'Meena S', phone: '9840022222', email: 'fasteners@example.com', gstin: '33AABCF2345G1ZQ', address: '45 Gandhi Road', city: 'Coimbatore', state: 'Tamil Nadu', pincode: '641001', paymentTermsDays: 45 },
  { name: 'Demo Powder Coatings', contactPerson: 'Arun P', phone: '9840033333', email: 'coatings@example.com', gstin: '29AABCP3456H1ZR', address: '7 Peenya Phase 2', city: 'Bengaluru', state: 'Karnataka', pincode: '560058', paymentTermsDays: 30 },
  { name: 'Demo Rubber & Plastics', contactPerson: 'Kavitha R', phone: '9840044444', email: 'rubber@example.com', gstin: '27AABCR4567J1ZS', address: '88 MIDC Area', city: 'Pune', state: 'Maharashtra', pincode: '411019', paymentTermsDays: 15 },
  { name: 'Demo Electricals & Wires', contactPerson: 'Suresh M', phone: '9840055555', email: 'wires@example.com', gstin: '33AABCE5678K1ZT', address: '3 Anna Salai', city: 'Chennai', state: 'Tamil Nadu', pincode: '600002', paymentTermsDays: 60 }
];

(async () => {
  const service = new PartyService({ collectionName: 'suppliers', archiveCollectionName: 'suppliers_archive', counterName: 'supplier', firstNumber: 60001 });
  const existing = new Set((await service.list()).map((s) => s.name));
  for (const supplier of SUPPLIERS) {
    if (existing.has(supplier.name)) { console.log(`Skipped (exists): ${supplier.name}`); continue; }
    const created = await service.create(supplier, 'seed');
    console.log(`Added ${created.code} - ${created.name}`);
  }
  process.exit(0);
})().catch((error) => { console.error(error); process.exit(1); });
