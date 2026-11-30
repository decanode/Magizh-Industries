const { db } = require('../config/firebase');
const {
  BomError, validateProductHeader, validateProductLines, normalizeSycdCode
} = require('../utils/bomValidation');
const { resolveCustomer } = require('./partyLink');
const { collections, loadMaterials, actorName, fail, sortNumeric } = require('./BomCommon');

// A SYCD (Schneider product) and its BOM. Every save is versioned: bom_product_revisions gets an immutable
// snapshot in the same transaction, and `revision` goes up by one.
class BomProductService {
  // Optional link to the Customer Master; a bad id is a 400 (not a server error)
  static async linkCustomer(customerId) {
    try {
      return await resolveCustomer(customerId);
    } catch (error) {
      if (error.code === 'VALIDATION') throw fail(error.message);
      throw error;
    }
  }

  static revisionDoc(product, actor, now) {
    return {
      sycdCode: product.sycdCode,
      revision: product.revision,
      name: product.name,
      customer: product.customer,
      lines: product.lines,
      savedAt: now,
      savedBy: actorName(actor)
    };
  }

  static revisionId(sycdCode, revision) {
    return `${sycdCode}_r${revision}`;
  }

  // Reads the variants a set of lines points at (inside the transaction) into a Map.
  static async readVariants(transaction, rawLines) {
    const ids = [...new Set((Array.isArray(rawLines) ? rawLines : []).map((line) => String(line?.variantId ?? '').trim()).filter(Boolean))];
    const snapshots = await Promise.all(ids.map((id) => transaction.get(collections.variants().doc(id))));
    const map = new Map();
    snapshots.forEach((snapshot) => { if (snapshot.exists) map.set(snapshot.id, snapshot.data()); });
    return map;
  }

  async list({ search = '', status } = {}) {
    if (status && !['active', 'archived'].includes(status)) throw fail('status must be active or archived');
    const snapshot = await collections.products().get();
    const term = String(search).trim().toLowerCase();
    return snapshot.docs
      .map((doc) => ({ sycdCode: doc.id, ...doc.data() }))
      .filter((product) => !status || product.status === status)
      .filter((product) => !term || [product.sycdCode, product.name, product.customer].some((value) => String(value || '').toLowerCase().includes(term)))
      .sort((a, b) => sortNumeric(a.sycdCode, b.sycdCode))
      .map((product) => ({
        sycdCode: product.sycdCode,
        name: product.name,
        customer: product.customer,
        customerNo: product.customerNo || '',
        status: product.status,
        revision: product.revision,
        ecCount: (product.lines || []).length,
        updatedAt: product.updatedAt
      }));
  }

  async get(sycdCode) {
    const snapshot = await collections.products().doc(normalizeSycdCode(sycdCode)).get();
    if (!snapshot.exists) throw new BomError('NOT_FOUND', 'SYCD not found');
    const product = { sycdCode: snapshot.id, ...snapshot.data() };
    const materials = await loadMaterials();
    const variantSnapshots = await Promise.all([...new Set(product.lines.map((line) => line.variantId))].map((id) => collections.variants().doc(id).get()));
    const variants = new Map(variantSnapshots.filter((s) => s.exists).map((s) => [s.id, s.data()]));

    product.lines = product.lines.map((line) => ({
      lineId: line.lineId,
      ecCode: line.ecCode,
      ecName: materials.get(line.ecCode)?.materialName || '',
      ecCatNo: materials.get(line.ecCode)?.catNo || '',
      variantId: line.variantId,
      variantLabel: variants.get(line.variantId)?.label || '',
      qtyPerUnit: line.qtyPerUnit,
      rawCount: (variants.get(line.variantId)?.lines || []).length
    }));
    return product;
  }

  async create(input, actor) {
    const header = validateProductHeader(input || {});
    const customerLink = await BomProductService.linkCustomer(input?.customerId);
    if (customerLink) header.value.customer = customerLink.name;
    const materials = await loadMaterials();
    const { sycdCode, name, customer } = header.value;
    const productRef = collections.products().doc(sycdCode || 'invalid');

    return db.runTransaction(async (transaction) => {
      const [existing, variants] = await Promise.all([
        transaction.get(productRef),
        BomProductService.readVariants(transaction, input?.lines)
      ]);
      const checked = validateProductLines(input?.lines, materials, variants);
      const errors = [...header.errors, ...checked.errors];
      if (errors.length) throw fail(errors);
      if (existing.exists) throw new BomError('CONFLICT', `SYCD ${sycdCode} already exists`, { sycdCode });

      const now = new Date().toISOString();
      const product = {
        sycdCode, name, customer, customerId: customerLink ? customerLink.id : '', customerNo: customerLink ? customerLink.code : '', status: 'active', revision: 1, lines: checked.lines,
        createdAt: now, createdBy: actorName(actor), updatedAt: now, updatedBy: actorName(actor)
      };
      transaction.set(productRef, product);
      transaction.set(collections.revisions().doc(BomProductService.revisionId(sycdCode, 1)), BomProductService.revisionDoc(product, actor, now));
      return product;
    });
  }

  async update(sycdCodeInput, input, actor) {
    const sycdCode = normalizeSycdCode(sycdCodeInput);
    const expected = input?.expectedRevision;
    if (!Number.isInteger(expected) || expected < 1) throw fail('expectedRevision is required');
    const materials = await loadMaterials();
    const customerLink = input.customerId === undefined ? undefined : await BomProductService.linkCustomer(input.customerId);
    const productRef = collections.products().doc(sycdCode);

    return db.runTransaction(async (transaction) => {
      const [snapshot, variants] = await Promise.all([
        transaction.get(productRef),
        BomProductService.readVariants(transaction, input?.lines)
      ]);
      if (!snapshot.exists) throw new BomError('NOT_FOUND', 'SYCD not found');
      const current = snapshot.data();
      if (current.status !== 'active') throw new BomError('ARCHIVED', 'An archived SYCD cannot be edited');
      if (current.revision !== expected) {
        throw new BomError('STALE_REVISION', 'This SYCD was changed by someone else. Reload it and try again.', { currentRevision: current.revision });
      }

      const header = validateProductHeader({ name: input.name, customer: input.customer }, { requireCode: false });
      if (customerLink) header.value.customer = customerLink.name;
      const checked = validateProductLines(input.lines, materials, variants);
      const errors = [...header.errors, ...checked.errors];
      if (errors.length) throw fail(errors);

      // keep an existing line's id when the same EC stays
      const lines = checked.lines.map((line) => {
        const old = current.lines.find((entry) => entry.ecCode === line.ecCode);
        return old ? { ...line, lineId: old.lineId } : line;
      });
      const now = new Date().toISOString();
      const updated = {
        ...current,
        name: header.value.name ?? current.name,
        customer: header.value.customer ?? current.customer,
        ...(customerLink === undefined ? {} : { customerId: customerLink ? customerLink.id : '', customerNo: customerLink ? customerLink.code : '' }),
        lines,
        revision: current.revision + 1,
        updatedAt: now,
        updatedBy: actorName(actor)
      };
      transaction.set(productRef, updated);
      transaction.set(collections.revisions().doc(BomProductService.revisionId(sycdCode, updated.revision)), BomProductService.revisionDoc({ ...updated, sycdCode }, actor, now));
      return updated;
    });
  }

  // Archiving keeps the document and its history; it does not create a new revision (no BOM content changes).
  async archive(sycdCodeInput, actor) {
    const productRef = collections.products().doc(normalizeSycdCode(sycdCodeInput));
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(productRef);
      if (!snapshot.exists) throw new BomError('NOT_FOUND', 'SYCD not found');
      const current = snapshot.data();
      if (current.status === 'archived') return current;
      const archived = { ...current, status: 'archived', updatedAt: new Date().toISOString(), updatedBy: actorName(actor) };
      transaction.set(productRef, archived);
      return archived;
    });
  }

  async revisions(sycdCodeInput) {
    const sycdCode = normalizeSycdCode(sycdCodeInput);
    const product = await collections.products().doc(sycdCode).get();
    if (!product.exists) throw new BomError('NOT_FOUND', 'SYCD not found');
    const snapshot = await collections.revisions().where('sycdCode', '==', sycdCode).get();
    return snapshot.docs
      .map((doc) => doc.data())
      .sort((a, b) => b.revision - a.revision)
      .map((revision) => ({ revision: revision.revision, savedAt: revision.savedAt, savedBy: revision.savedBy, name: revision.name, lineCount: (revision.lines || []).length }));
  }
}

module.exports = BomProductService;
