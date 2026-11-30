const { db } = require('../config/firebase');
const { BomError } = require('../utils/bomValidation');
const { fail, actorName } = require('./BomCommon');
const { resolveCustomer } = require('./partyLink');
const { statusOf, daysLeft, todayIso } = require('../utils/supplierPrice');
const { validateCustomerPriceInput, findCustomerConflicts } = require('../utils/customerPrice');

const records = () => db.collection('customer_material_prices');

// What a customer pays for a Final Material (price, optional discount, validity) and the customer's own part number.
// Same date rules as supplier prices: no overlap for one customer and material. Never deleted: deactivate instead.
class CustomerPriceService {
  async finalMaterialByCode(materialCode) {
    const snapshot = await db.collection('Master_material').where('materialCode', '==', String(materialCode ?? '').trim()).get();
    const doc = snapshot.docs.find((d) => d.data().status === 'active');
    if (!doc) throw fail('Final Material not found or not active');
    if (doc.data().materialFlow !== 'FIN') throw fail('Customer prices can only be set for Final Materials');
    return { id: doc.id, ...doc.data() };
  }

  async linkCustomer(customerId) {
    try {
      const customer = await resolveCustomer(customerId);
      if (!customer) throw fail('Choose a customer');
      return customer;
    } catch (error) {
      if (error.code === 'VALIDATION' && !(error instanceof BomError)) throw fail(error.message);
      throw error;
    }
  }

  static shape(id, data, today = todayIso()) {
    return { id, ...data, status: statusOf(data, today), daysLeft: daysLeft(data, today) };
  }

  async list({ customerId, materialCode, includeInactive = false } = {}) {
    let query = records();
    if (materialCode) query = query.where('materialCode', '==', String(materialCode));
    const snapshot = await query.get();
    const today = todayIso();
    return snapshot.docs
      .map((d) => CustomerPriceService.shape(d.id, d.data(), today))
      .filter((r) => !customerId || r.customerId === customerId)
      .filter((r) => includeInactive || r.active !== false)
      .sort((a, b) => String(a.materialCode).localeCompare(String(b.materialCode), undefined, { numeric: true }) || String(b.validFrom).localeCompare(String(a.validFrom)));
  }

  async create(input, actor) {
    const checked = validateCustomerPriceInput(input);
    if (checked.errors.length) throw fail(checked.errors);
    const material = await this.finalMaterialByCode(input.materialCode);
    const customer = await this.linkCustomer(input.customerId);
    const newRef = records().doc();

    return db.runTransaction(async (transaction) => {
      const others = await transaction.get(records().where('materialCode', '==', material.materialCode));
      const now = new Date().toISOString();
      const doc = {
        customerId: customer.id, customerNo: customer.code, customerName: customer.name,
        materialCode: material.materialCode, ...checked.value, active: true,
        createdAt: now, createdBy: actorName(actor), updatedAt: now, updatedBy: actorName(actor)
      };
      const conflicts = findCustomerConflicts({ id: newRef.id, ...doc }, others.docs.map((d) => ({ id: d.id, ...d.data() })));
      if (conflicts.length) throw fail(conflicts);
      transaction.set(newRef, doc);
      return CustomerPriceService.shape(newRef.id, doc);
    });
  }

  async update(id, input, actor) {
    const ref = records().doc(String(id));
    const checked = validateCustomerPriceInput(input);
    if (checked.errors.length) throw fail(checked.errors);
    const customer = input.customerId !== undefined && input.customerId !== '' ? await this.linkCustomer(input.customerId) : null;

    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new BomError('NOT_FOUND', 'Price record not found');
      const current = snapshot.data();
      if (current.active === false) throw new BomError('ARCHIVED', 'A deactivated price cannot be changed');
      const others = await transaction.get(records().where('materialCode', '==', current.materialCode));
      const updated = {
        ...current,
        ...(customer ? { customerId: customer.id, customerNo: customer.code, customerName: customer.name } : {}),
        ...checked.value, updatedAt: new Date().toISOString(), updatedBy: actorName(actor)
      };
      const conflicts = findCustomerConflicts({ id: String(id), ...updated }, others.docs.filter((d) => d.id !== String(id)).map((d) => ({ id: d.id, ...d.data() })));
      if (conflicts.length) throw fail(conflicts);
      transaction.set(ref, updated);
      return CustomerPriceService.shape(String(id), updated);
    });
  }

  async deactivate(id, actor) {
    const ref = records().doc(String(id));
    const snapshot = await ref.get();
    if (!snapshot.exists) throw new BomError('NOT_FOUND', 'Price record not found');
    await ref.update({ active: false, updatedAt: new Date().toISOString(), updatedBy: actorName(actor) });
    return CustomerPriceService.shape(String(id), { ...snapshot.data(), active: false });
  }
}

module.exports = CustomerPriceService;
