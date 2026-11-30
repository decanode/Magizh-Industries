const { db } = require('../config/firebase');
const { BomError, signatureOf, validateVariantLines, validateEc, newLineId } = require('../utils/bomValidation');
const { decodeUpload, parseRows, buildPlan, buildTemplate, MAX_ROWS, norm, nameKey } = require('../utils/bomUpload');
const { collections, actorName, fail } = require('./BomCommon');
const BomVariantService = require('./BomVariantService');
const BomProductService = require('./BomProductService');

const MAX_WRITES = 450; // Firestore allows 500 writes per transaction
const CLASS_PREFIX = { A: '1', B: '2', C: '3', D: '4', F: '5' }; // same scheme as masterService.generateMaterialCode

const archiveCollection = () => db.collection('Material_Archive');
const read = (reader, query) => (reader ? reader.get(query) : query.get());

class BomUploadService {
  // Everything buildPlan needs. With a transaction as `reader` every read is part of the transaction, so what the plan
  // was built from is guaranteed to still hold at commit.
  async loadContext(reader = null) {
    const [materialSnapshot, archiveSnapshot, variantSnapshot, productSnapshot] = await Promise.all([
      read(reader, collections.materials()),
      read(reader, archiveCollection()),
      read(reader, collections.variants().where('status', '==', 'active')),
      read(reader, collections.products())
    ]);

    const materials = new Map();
    const activeByName = new Map();
    const archivedNames = new Set();
    const archivedCodes = new Set();
    const codeRows = []; // class + code of every material, active and archived (for numbering)

    materialSnapshot.forEach((doc) => {
      const data = { id: doc.id, ...doc.data() };
      if (data.materialCode === undefined || data.materialCode === null) return;
      const code = String(data.materialCode);
      materials.set(code, data);
      codeRows.push({ class: data.class, materialCode: code });
      const key = `${data.materialFlow}|${nameKey(data.materialName)}`;
      if (data.status === 'archived') archivedNames.add(key);
      else {
        if (!activeByName.has(key)) activeByName.set(key, []);
        activeByName.get(key).push(data);
      }
    });
    archiveSnapshot.forEach((doc) => {
      const data = doc.data();
      if (data.materialCode !== undefined && data.materialCode !== null) {
        archivedCodes.add(String(data.materialCode));
        codeRows.push({ class: data.class, materialCode: String(data.materialCode) });
      }
      archivedNames.add(`${data.materialFlow}|${nameKey(data.materialName)}`);
    });

    const variantsByEc = new Map();
    variantSnapshot.forEach((doc) => {
      const variant = { variantId: doc.id, ...doc.data() };
      if (!variantsByEc.has(variant.ecCode)) variantsByEc.set(variant.ecCode, []);
      variantsByEc.get(variant.ecCode).push(variant);
    });
    const products = new Map(productSnapshot.docs.map((doc) => [doc.id, { sycdCode: doc.id, ...doc.data() }]));
    return { materials, activeByName, archivedNames, archivedCodes, codeRows, variantsByEc, products };
  }

  template() {
    return buildTemplate();
  }

  // Parses and validates; saves nothing.
  async preview(body) {
    const rows = parseRows(decodeUpload(body || {}));
    const context = await this.loadContext();
    const { errors, warnings, plan } = buildPlan(rows, context);
    return { valid: errors.length === 0, rowCount: rows.length, errors, warnings, plan };
  }

  // Turns a plan back into upload rows so the commit runs the very same validation as the preview. Existing materials
  // and variants are referred to by code (their stored data is used); only materials planned for creation carry details.
  rowsFromPlan(plan, context) {
    if (!plan || !Array.isArray(plan.products) || plan.products.length === 0) throw fail('The plan has no SYCDs');
    const plannedVariants = new Map((Array.isArray(plan.variants) ? plan.variants : []).map((variant) => [variant?.ref, variant]));
    const plannedMaterials = new Map((Array.isArray(plan.materials) ? plan.materials : []).map((material) => [material?.ref, material]));
    const existingById = new Map();
    context.variantsByEc.forEach((list) => list.forEach((variant) => existingById.set(variant.variantId, variant)));

    const emptyDetails = { class: '', category: '', catNo: '', hsnCode: '', supplierName: '', supplierCode: '', cgst: '', sgst: '', igst: '', costPerItem: '', unit: '' };
    const detailsOf = (material) => ({
      class: String(material.class ?? ''), category: String(material.category ?? ''), catNo: String(material.catNo ?? ''), hsnCode: String(material.hsnCode ?? ''),
      supplierName: String(material.supplierName ?? ''), supplierCode: String(material.supplierCode ?? ''), cgst: String(material.cgst ?? ''),
      sgst: String(material.sgst ?? ''), igst: String(material.igst ?? ''), costPerItem: String(material.costPerItem ?? ''), unit: String(material.unit ?? '')
    });
    const plannedMaterial = (ref, role) => {
      const material = plannedMaterials.get(ref);
      if (!material || material.role !== role || !String(material.materialName || '').trim()) throw fail('The plan refers to an unknown material. Run the preview again.');
      return material;
    };

    const rows = [];
    let rowNo = 1;
    for (const product of plan.products) {
      if (!product || !Array.isArray(product.lines)) throw fail('The plan is malformed');
      for (const line of product.lines) {
        const ecCode = line?.ecCode ? String(line.ecCode) : '';
        const ecMaterial = ecCode ? null : plannedMaterial(line?.ecRef, 'EC');
        let label;
        let raws; // [{ code, name, details }]
        if (line?.variantId) {
          const variant = existingById.get(String(line.variantId));
          if (!variant) throw fail(`Variant ${line.variantId} is not an active variant any more. Run the preview again.`);
          if (!ecCode || variant.ecCode !== ecCode) throw fail(`Variant ${line.variantId} does not belong to EC ${ecCode}`);
          label = variant.label;
          raws = (variant.lines || []).map((raw) => ({ code: String(raw.materialCode), name: '', details: emptyDetails, qtyPerUnit: raw.qtyPerUnit }));
        } else {
          const planned = plannedVariants.get(line?.newVariantRef);
          if (!planned || (planned.ecCode || '') !== ecCode || (!ecCode && planned.ecRef !== line?.ecRef)) throw fail(`The plan refers to an unknown variant for EC ${line?.ecName || ecCode}`);
          label = planned.label;
          if (!Array.isArray(planned.lines)) throw fail('The plan is malformed');
          raws = planned.lines.map((raw) => {
            if (raw?.materialCode) return { code: String(raw.materialCode), name: '', details: emptyDetails, qtyPerUnit: raw.qtyPerUnit };
            const material = plannedMaterial(raw?.materialRef, 'RAW');
            return { code: '', name: String(material.materialName), details: detailsOf(material), qtyPerUnit: raw.qtyPerUnit };
          });
        }
        for (const raw of raws) {
          rows.push({
            row: rowNo++,
            sycdCode: String(product.sycdCode ?? ''),
            sycdName: String(product.name ?? ''),
            ecName: ecMaterial ? String(ecMaterial.materialName) : '',
            ecCode,
            label: String(label ?? ''),
            ecQty: line.qtyPerUnit,
            rawName: raw.name,
            rawCode: raw.code,
            rawQty: raw.qtyPerUnit,
            details: raw.details
          });
          if (rowNo > MAX_ROWS + 1) throw fail(`The plan is larger than ${MAX_ROWS} rows`);
        }
      }
    }
    return rows;
  }

  // Next material numbers per class, exactly like masterService.generateMaterialCode but handed out consecutively.
  static codeAllocator(codeRows) {
    const highest = {};
    codeRows.forEach(({ class: klass, materialCode }) => {
      const code = parseInt(materialCode, 10);
      if (!Number.isNaN(code) && code > (highest[klass] || 0)) highest[klass] = code;
    });
    return (klass) => {
      const prefix = CLASS_PREFIX[klass];
      if (!prefix) throw fail(`Cannot number a material of class ${klass}`);
      const next = !highest[klass] ? parseInt(`${prefix}0001`, 10) : highest[klass] + 1;
      highest[klass] = next;
      return String(next);
    };
  }

  async commit(body, actor) {
    const clientPlan = body?.plan;
    // cheap shape check before any transaction
    this.rowsFromPlan(clientPlan, await this.loadContext());
    const result = { created: { products: 0, variants: 0, materials: 0 }, updated: { products: 0, variants: 0 }, materials: [] };

    await db.runTransaction(async (transaction) => {
      result.created = { products: 0, variants: 0, materials: 0 };
      result.updated = { products: 0, variants: 0 };
      result.materials = [];

      // 1. all reads, inside the transaction: master data, archive, variants, products
      const context = await this.loadContext(transaction);
      const rows = this.rowsFromPlan(clientPlan, context);
      const { errors, plan } = buildPlan(rows, context);
      if (errors.length) {
        throw new BomError('VALIDATION', `The plan is no longer valid (${errors.length} problem(s)). Run the preview again.`, undefined, errors.map((e) => `Row ${e.row}: ${e.message}`));
      }
      // The data must not have moved since the preview in a way that changes what is saved to a SYCD
      for (const product of clientPlan.products) {
        const fresh = plan.products.find((entry) => entry.sycdCode === String(product.sycdCode || '').trim().toUpperCase());
        if (!fresh || fresh.action !== product.action || (fresh.currentRevision || 0) !== (product.currentRevision || 0)) {
          throw new BomError('CONFLICT', `SYCD ${product.sycdCode} was changed by someone else since the preview. Run the preview again.`);
        }
      }

      // Write budget (counted before anything is written)
      const newVariantEcs = new Set(plan.variants.map((variant) => variant.ecCode || variant.ecRef));
      const writes = plan.materials.length + plan.variants.length + newVariantEcs.size + plan.products.length * 2;
      if (writes > MAX_WRITES) throw new BomError('TOO_LARGE', `This upload would write ${writes} documents; split the file into smaller ones (limit ${MAX_WRITES}).`);

      // 2. number the new materials (same scheme as the master screen) and build their documents
      const allocate = BomUploadService.codeAllocator(context.codeRows);
      const now = new Date().toISOString();
      const codeByRef = new Map();
      const newMaterialDocs = [];
      const materials = new Map(context.materials);
      plan.materials.forEach((planned) => {
        const materialCode = allocate(planned.class);
        const doc = {
          materialCode,
          materialFlow: planned.materialFlow,
          class: planned.class,
          category: planned.category,
          materialName: planned.materialName,
          catNo: planned.catNo || '',
          hsnCode: planned.hsnCode || '',
          supplierName: planned.supplierName || '',
          supplierCode: planned.supplierCode || '',
          cgst: planned.cgst || '',
          igst: planned.igst || '',
          sgst: planned.sgst || '',
          costPerItem: planned.costPerItem || '',
          unit: planned.unit || 'EA',
          createdAt: now,
          updatedAt: now,
          createdBy: actor?.userId || null,
          status: 'active'
        };
        codeByRef.set(planned.ref, materialCode);
        materials.set(materialCode, doc);
        newMaterialDocs.push({ ref: collections.materials().doc(), doc, role: planned.role });
      });
      const codeOf = (code, ref) => code || codeByRef.get(ref);

      // 3. variant numbers (more reads, still before any write)
      const newByEc = new Map();
      plan.variants.forEach((variant) => {
        const ecCode = codeOf(variant.ecCode, variant.ecRef);
        if (!newByEc.has(ecCode)) newByEc.set(ecCode, []);
        newByEc.get(ecCode).push(variant);
      });
      const reservations = new Map();
      for (const [ecCode, list] of newByEc) reservations.set(ecCode, await BomVariantService.reserveNumbers(transaction, ecCode, list.length));

      // 4. build everything in memory and validate it against the final master data
      const variantIdByRef = new Map();
      const newVariantDocs = [];
      for (const [ecCode, list] of newByEc) {
        const reservation = reservations.get(ecCode);
        const ecError = validateEc(ecCode, materials);
        if (ecError) throw fail(ecError);
        list.forEach((variant, offset) => {
          if (reservation.activeLabels.has(variant.label.toLowerCase())) {
            throw new BomError('CONFLICT', `Variant label "${variant.label}" for EC ${variant.ecName} was taken meanwhile. Run the preview again.`);
          }
          const validated = validateVariantLines(
            variant.lines.map((line) => ({ materialCode: codeOf(line.materialCode, line.materialRef), qtyPerUnit: line.qtyPerUnit })),
            ecCode,
            materials
          );
          if (validated.errors.length) throw fail(validated.errors);
          const doc = BomVariantService.buildDoc({ ecCode, variantNo: reservation.first + offset, label: variant.label, lines: validated.lines, actor, now });
          variantIdByRef.set(variant.ref, doc.variantId);
          newVariantDocs.push(doc);
        });
      }

      // 5. writes
      newMaterialDocs.forEach(({ ref, doc, role }) => {
        transaction.set(ref, doc);
        result.materials.push({ materialCode: doc.materialCode, materialName: doc.materialName, role });
      });
      result.created.materials = newMaterialDocs.length;
      reservations.forEach((reservation) => reservation.commit());
      newVariantDocs.forEach((doc) => transaction.set(collections.variants().doc(doc.variantId), doc));
      result.created.variants = newVariantDocs.length;

      plan.products.forEach((product) => {
        const current = context.products.get(product.sycdCode) || null;
        const lines = product.lines.map((line) => {
          const ecCode = codeOf(line.ecCode, line.ecRef);
          const old = current?.lines?.find((entry) => entry.ecCode === ecCode);
          return {
            lineId: old?.lineId || newLineId(),
            ecCode,
            variantId: line.variantId || variantIdByRef.get(line.newVariantRef),
            qtyPerUnit: line.qtyPerUnit
          };
        });
        const revision = current ? current.revision + 1 : 1;
        const { id: ignoredId, ...currentFields } = current || {};
        const doc = {
          ...(current ? currentFields : { createdAt: now, createdBy: actorName(actor), status: 'active' }),
          sycdCode: product.sycdCode,
          name: product.name,
          customer: product.customer,
          lines,
          revision,
          updatedAt: now,
          updatedBy: actorName(actor)
        };
        transaction.set(collections.products().doc(product.sycdCode), doc);
        transaction.set(collections.revisions().doc(BomProductService.revisionId(product.sycdCode, revision)), BomProductService.revisionDoc(doc, actor, now));
        if (current) result.updated.products += 1;
        else result.created.products += 1;
      });
    });

    return result;
  }
}

module.exports = BomUploadService;
