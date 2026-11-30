const { db } = require('../config/firebase');
const {
  BomError, signatureOf, validateEc, validateLabel, validateVariantLines
} = require('../utils/bomValidation');
const { collections, loadMaterials, actorName, fail, usageFromProducts, sortNumeric } = require('./BomCommon');
const BomStockService = require('./BomStockService');

// An EC variant = one EC + one raw material list. A variant is the unit of stock.
class BomVariantService {
  // Reads (inside the transaction) what is needed to hand out new variant numbers for an EC. Numbers are never
  // reused: they come from the larger of a per-EC counter and the highest number ever seen in bom_variants.
  // Call before any write in the transaction, then call commit() once.
  static async reserveNumbers(transaction, ecCode, count) {
    const counterRef = collections.counters().doc(`variant-${ecCode}`);
    const [counter, existing] = await Promise.all([
      transaction.get(counterRef),
      transaction.get(collections.variants().where('ecCode', '==', ecCode))
    ]);
    let highest = counter.exists ? Number(counter.data().last) || 0 : 0;
    const activeLabels = new Map();
    existing.forEach((doc) => {
      const data = doc.data();
      highest = Math.max(highest, Number(data.variantNo) || 0);
      if (data.status === 'active') activeLabels.set(String(data.label).trim().toLowerCase(), doc.id);
    });
    return {
      first: highest + 1,
      activeLabels,
      commit: () => transaction.set(counterRef, { last: highest + count }, { merge: true })
    };
  }

  static buildDoc({ ecCode, variantNo, label, lines, actor, now }) {
    return {
      variantId: `${ecCode}-V${variantNo}`,
      ecCode,
      variantNo,
      label,
      status: 'active',
      lines,
      signature: signatureOf(lines),
      createdAt: now,
      createdBy: actorName(actor),
      updatedAt: now,
      updatedBy: actorName(actor)
    };
  }

  static summary(variant, materials, usage) {
    return {
      variantId: variant.variantId,
      ecCode: variant.ecCode,
      ecName: materials.get(variant.ecCode)?.materialName || '',
      label: variant.label,
      status: variant.status,
      lineCount: (variant.lines || []).length,
      usedBy: (usage.get(variant.variantId) || []).map((entry) => entry.sycdCode).sort(sortNumeric)
    };
  }

  async list({ ecCode, status } = {}) {
    if (status && !['active', 'archived'].includes(status)) throw fail('status must be active or archived');
    let query = collections.variants();
    if (ecCode) query = query.where('ecCode', '==', String(ecCode).trim());
    const [snapshot, materials, products] = await Promise.all([query.get(), loadMaterials(), collections.products().get()]);
    const usage = usageFromProducts(products.docs);
    return snapshot.docs
      .map((doc) => ({ variantId: doc.id, ...doc.data() }))
      .filter((variant) => !status || variant.status === status)
      .sort((a, b) => sortNumeric(a.ecCode, b.ecCode) || a.variantNo - b.variantNo)
      .map((variant) => BomVariantService.summary(variant, materials, usage));
  }

  async get(variantId) {
    const snapshot = await collections.variants().doc(String(variantId)).get();
    if (!snapshot.exists) throw new BomError('NOT_FOUND', 'Variant not found');
    const [materials, products] = await Promise.all([loadMaterials(), collections.products().get()]);
    const usage = usageFromProducts(products.docs);
    const item = { variantId: snapshot.id, ...snapshot.data() };
    item.ecName = materials.get(item.ecCode)?.materialName || '';
    item.lines = (item.lines || []).map((line) => ({ ...line, materialName: materials.get(line.materialCode)?.materialName || '', supplierNo: materials.get(line.materialCode)?.supplierNo || '', supplierName: materials.get(line.materialCode)?.supplierName || '' }));
    return { item, usedBy: usage.get(item.variantId) || [] };
  }

  async create(input, actor) {
    const ecCode = String(input?.ecCode ?? '').trim();
    const materials = await loadMaterials();
    const errors = [];
    const ecError = validateEc(ecCode, materials);
    if (ecError) errors.push(ecError);
    const label = validateLabel(input?.label);
    if (label.error) errors.push(label.error);
    const validated = validateVariantLines(input?.lines, ecCode, materials);
    errors.push(...validated.errors);
    if (errors.length) throw fail(errors);

    return db.runTransaction(async (transaction) => {
      const reservation = await BomVariantService.reserveNumbers(transaction, ecCode, 1);
      if (reservation.activeLabels.has(label.value.toLowerCase())) {
        throw fail(`Another active variant of EC ${ecCode} already uses the label "${label.value}"`);
      }
      const doc = BomVariantService.buildDoc({
        ecCode, variantNo: reservation.first, label: label.value, lines: validated.lines, actor, now: new Date().toISOString()
      });
      reservation.commit();
      transaction.set(collections.variants().doc(doc.variantId), doc);
      return doc;
    });
  }

  async update(variantId, input, actor) {
    const ref = collections.variants().doc(String(variantId));
    const materials = await loadMaterials();

    return db.runTransaction(async (transaction) => {
      const [snapshot, products, siblings] = await Promise.all([
        transaction.get(ref),
        transaction.get(collections.products().where('status', '==', 'active')),
        transaction.get(collections.variants().where('status', '==', 'active'))
      ]);
      if (!snapshot.exists) throw new BomError('NOT_FOUND', 'Variant not found');
      const current = snapshot.data();
      if (current.status !== 'active') throw new BomError('ARCHIVED', 'An archived variant cannot be edited');

      const errors = [];
      let label = current.label;
      if (input?.label !== undefined) {
        const checked = validateLabel(input.label);
        if (checked.error) errors.push(checked.error);
        else label = checked.value;
      }
      let lines = current.lines;
      if (input?.lines !== undefined) {
        const validated = validateVariantLines(input.lines, current.ecCode, materials);
        errors.push(...validated.errors);
        // keep an existing line's id when the same material stays
        lines = validated.lines.map((line) => {
          const old = current.lines.find((entry) => entry.materialCode === line.materialCode);
          return old ? { ...line, lineId: old.lineId } : line;
        });
      }
      siblings.forEach((doc) => {
        const other = doc.data();
        if (doc.id !== variantId && other.ecCode === current.ecCode && String(other.label).trim().toLowerCase() === label.toLowerCase()) {
          errors.push(`Another active variant of EC ${current.ecCode} already uses the label "${label}"`);
        }
      });
      if (errors.length) throw fail(errors);

      const usedBy = usageFromProducts(products.docs).get(variantId) || [];
      if (usedBy.length > 1 && input?.confirmSharedEdit !== true) {
        throw new BomError(
          'SHARED_VARIANT',
          `This variant is shared by ${usedBy.length} SYCDs. Editing it changes all of them. Confirm, or clone it for one SYCD.`,
          { usedBy: usedBy.map((entry) => entry.sycdCode) }
        );
      }

      const updated = {
        ...current,
        label,
        lines,
        signature: signatureOf(lines),
        updatedAt: new Date().toISOString(),
        updatedBy: actorName(actor)
      };
      transaction.set(ref, updated);
      return updated;
    });
  }

  async clone(variantId, input, actor) {
    const label = validateLabel(input?.label);
    if (label.error) throw fail(label.error);
    const source = await collections.variants().doc(String(variantId)).get();
    if (!source.exists) throw new BomError('NOT_FOUND', 'Variant not found');
    const { ecCode, lines } = source.data();
    const materials = await loadMaterials();
    // the copy must be valid today (a raw material may have been archived since)
    const validated = validateVariantLines(lines.map(({ lineId, ...rest }) => rest), ecCode, materials);
    const ecError = validateEc(ecCode, materials);
    const errors = [...(ecError ? [ecError] : []), ...validated.errors];
    if (errors.length) throw fail(errors);

    return db.runTransaction(async (transaction) => {
      const reservation = await BomVariantService.reserveNumbers(transaction, ecCode, 1);
      if (reservation.activeLabels.has(label.value.toLowerCase())) {
        throw fail(`Another active variant of EC ${ecCode} already uses the label "${label.value}"`);
      }
      const doc = BomVariantService.buildDoc({
        ecCode, variantNo: reservation.first, label: label.value, lines: validated.lines, actor, now: new Date().toISOString()
      });
      reservation.commit();
      transaction.set(collections.variants().doc(doc.variantId), doc);
      return doc;
    });
  }

  async archive(variantId, actor) {
    const ref = collections.variants().doc(String(variantId));
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new BomError('NOT_FOUND', 'Variant not found');
      const current = snapshot.data();
      if (current.status === 'archived') return current;

      const [products, rows, activeIds] = await Promise.all([
        transaction.get(collections.products().where('status', '==', 'active')),
        BomStockService.ledgerRows(current.ecCode, transaction),
        BomStockService.activeVariantIds(current.ecCode, transaction)
      ]);
      const usedBy = usageFromProducts(products.docs).get(variantId) || [];
      if (usedBy.length) {
        throw new BomError('IN_USE', `This variant is used by ${usedBy.map((entry) => entry.sycdCode).join(', ')}. Remove it from those SYCDs first.`, { usedBy: usedBy.map((entry) => entry.sycdCode) });
      }
      const balance = BomStockService.variantBalance(rows, variantId, activeIds);
      if (balance !== 0) {
        throw new BomError('IN_USE', `This variant still has stock (${balance}). Use or adjust the stock before archiving it.`, { balance });
      }

      const archived = { ...current, status: 'archived', updatedAt: new Date().toISOString(), updatedBy: actorName(actor) };
      transaction.set(ref, archived);
      return archived;
    });
  }

  async match({ ecCode, lines }) {
    const code = String(ecCode ?? '').trim();
    const materials = await loadMaterials();
    const ecError = validateEc(code, materials);
    const validated = validateVariantLines(lines, code, materials);
    const errors = [...(ecError ? [ecError] : []), ...validated.errors];
    if (errors.length) throw fail(errors);

    const [snapshot, products] = await Promise.all([
      collections.variants().where('ecCode', '==', code).where('signature', '==', signatureOf(validated.lines)).get(),
      collections.products().get()
    ]);
    const usage = usageFromProducts(products.docs);
    return snapshot.docs
      .map((doc) => ({ variantId: doc.id, ...doc.data() }))
      .filter((variant) => variant.status === 'active')
      .sort((a, b) => a.variantNo - b.variantNo)
      .map((variant) => BomVariantService.summary(variant, materials, usage));
  }
}

module.exports = BomVariantService;
