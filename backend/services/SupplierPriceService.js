const { db } = require('../config/firebase');
const { BomError } = require('../utils/bomValidation');
const { fail, actorName } = require('./BomCommon');
const { resolveSupplier } = require('./partyLink');
const { validatePriceInput, findConflicts, statusOf, daysLeft, currentBest, todayIso } = require('../utils/supplierPrice');

const records = () => db.collection('supplier_material_info');

// Supplier price records for raw materials (like a purchasing info record): one supplier + one raw material + price
// + validity dates + preferred flag. Dates of one supplier/material never overlap; only one preferred supplier at a time.
// Records are never deleted: deactivate instead.
class SupplierPriceService {
  async rawMaterialByCode(materialCode) {
    const snapshot = await db.collection('Master_material').where('materialCode', '==', String(materialCode ?? '').trim()).get();
    const doc = snapshot.docs.find((d) => d.data().status === 'active');
    if (!doc) throw fail('Raw material not found or not active');
    if (doc.data().materialFlow !== 'BOM') throw fail('Prices can only be set for raw materials');
    return { ref: doc.ref, ...doc.data(), id: doc.id };
  }

  async linkSupplier(supplierId) {
    try {
      const supplier = await resolveSupplier(supplierId);
      if (!supplier) throw fail('Choose a supplier');
      return supplier;
    } catch (error) {
      if (error.code === 'VALIDATION' && !(error instanceof BomError)) throw fail(error.message);
      throw error;
    }
  }

  static shape(id, data, today = todayIso()) {
    return { id, ...data, status: statusOf(data, today), daysLeft: daysLeft(data, today) };
  }

  async list({ supplierId, materialCode, includeInactive = false } = {}) {
    let query = records();
    if (materialCode) query = query.where('materialCode', '==', String(materialCode));
    const snapshot = await query.get();
    const today = todayIso();
    return snapshot.docs
      .map((d) => SupplierPriceService.shape(d.id, d.data(), today))
      .filter((r) => !supplierId || r.supplierId === supplierId)
      .filter((r) => includeInactive || r.active !== false)
      .sort((a, b) => String(a.materialCode).localeCompare(String(b.materialCode), undefined, { numeric: true }) || String(b.validFrom).localeCompare(String(a.validFrom)));
  }

  // Map materialCode -> best current record (preferred, else cheapest). One read, used by the tracker.
  async currentByMaterial() {
    const snapshot = await records().get();
    const byMaterial = new Map();
    snapshot.forEach((d) => {
      const data = d.data();
      if (!byMaterial.has(data.materialCode)) byMaterial.set(data.materialCode, []);
      byMaterial.get(data.materialCode).push({ id: d.id, ...data });
    });
    const best = new Map();
    byMaterial.forEach((list, code) => {
      const pick = currentBest(list);
      if (pick) best.set(code, pick);
    });
    return best;
  }

  // Keep the material's "main supplier" field equal to the supplier we buy from today
  static syncMaterial(transaction, materialRef, allRecords) {
    const pick = currentBest(allRecords);
    if (!pick) return;
    transaction.update(materialRef, {
      supplierId: pick.supplierId, supplierNo: pick.supplierNo, supplierName: pick.supplierName, updatedAt: new Date().toISOString()
    });
  }

  async create(input, actor) {
    const checked = validatePriceInput(input);
    if (checked.errors.length) throw fail(checked.errors);
    const material = await this.rawMaterialByCode(input.materialCode);
    const supplier = await this.linkSupplier(input.supplierId);
    const newRef = records().doc();

    return db.runTransaction(async (transaction) => {
      const others = await transaction.get(records().where('materialCode', '==', material.materialCode));
      const otherRecords = others.docs.map((d) => ({ id: d.id, ...d.data() }));
      const now = new Date().toISOString();
      const doc = {
        supplierId: supplier.id, supplierNo: supplier.code, supplierName: supplier.name,
        materialCode: material.materialCode, ...checked.value, active: true,
        createdAt: now, createdBy: actorName(actor), updatedAt: now, updatedBy: actorName(actor)
      };
      const conflicts = findConflicts({ id: newRef.id, ...doc }, otherRecords);
      if (conflicts.length) throw fail(conflicts);
      transaction.set(newRef, doc);
      SupplierPriceService.syncMaterial(transaction, material.ref, [...otherRecords, { id: newRef.id, ...doc }]);
      return SupplierPriceService.shape(newRef.id, doc);
    });
  }

  async update(id, input, actor) {
    const ref = records().doc(String(id));
    const checked = validatePriceInput(input);
    if (checked.errors.length) throw fail(checked.errors);
    const supplier = input.supplierId !== undefined && input.supplierId !== '' ? await this.linkSupplier(input.supplierId) : null;

    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new BomError('NOT_FOUND', 'Price record not found');
      const current = snapshot.data();
      if (current.active === false) throw new BomError('ARCHIVED', 'A deactivated price cannot be changed');
      const materialSnap = await transaction.get(db.collection('Master_material').where('materialCode', '==', current.materialCode));
      const materialDoc = materialSnap.docs.find((d) => d.data().status === 'active');
      const others = await transaction.get(records().where('materialCode', '==', current.materialCode));
      const otherRecords = others.docs.filter((d) => d.id !== String(id)).map((d) => ({ id: d.id, ...d.data() }));
      const updated = {
        ...current,
        ...(supplier ? { supplierId: supplier.id, supplierNo: supplier.code, supplierName: supplier.name } : {}),
        ...checked.value, updatedAt: new Date().toISOString(), updatedBy: actorName(actor)
      };
      const conflicts = findConflicts({ id: String(id), ...updated }, otherRecords);
      if (conflicts.length) throw fail(conflicts);
      transaction.set(ref, updated);
      if (materialDoc) SupplierPriceService.syncMaterial(transaction, materialDoc.ref, [...otherRecords, { id: String(id), ...updated }]);
      return SupplierPriceService.shape(String(id), updated);
    });
  }

  async deactivate(id, actor) {
    const ref = records().doc(String(id));
    const snapshot = await ref.get();
    if (!snapshot.exists) throw new BomError('NOT_FOUND', 'Price record not found');
    await ref.update({ active: false, preferred: false, updatedAt: new Date().toISOString(), updatedBy: actorName(actor) });
    return SupplierPriceService.shape(String(id), { ...snapshot.data(), active: false, preferred: false });
  }
}

module.exports = SupplierPriceService;
