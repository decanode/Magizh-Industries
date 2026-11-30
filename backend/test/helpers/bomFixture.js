// Test helper (emulator only): gives every test material its own throwaway SYCD + variant, so orders created by the older
// sales-order / delivery / invoice tests satisfy the "Parent SYCD is required" rule without changing what they check.
module.exports = (db, track) => {
  const bySalesMaterialId = new Map(); // Master_material doc id -> { sycdCode, ecCode, variantId }
  const productRefs = new Map();
  const now = new Date().toISOString();

  const register = async ({ id, materialCode }) => {
    const variantId = `${materialCode}-V1`;
    const sycdCode = `SYCDT${materialCode}`.toUpperCase();
    await track(db.collection('bom_variants').doc(variantId)).set({
      variantId, ecCode: materialCode, variantNo: 1, label: `Test ${materialCode}`, status: 'active', lines: [], signature: '', createdAt: now, updatedAt: now
    });
    const productRef = track(db.collection('bom_products').doc(sycdCode));
    await productRef.set({
      sycdCode, name: `Test ${sycdCode}`, customer: 'Schneider', status: 'active', revision: 1,
      lines: [{ lineId: 'l1', ecCode: materialCode, variantId, qtyPerUnit: 1 }], createdAt: now, updatedAt: now
    });
    productRefs.set(sycdCode, productRef);
    bySalesMaterialId.set(id, { sycdCode, ecCode: materialCode, variantId });
  };

  // Wraps service.create: picks the first line's SYCD and makes sure every other line's EC is in that SYCD's BOM.
  const patchCreate = (service) => {
    const original = service.create.bind(service);
    service.create = async (input, ...rest) => {
      const first = (input?.lines || []).map((line) => bySalesMaterialId.get(line.materialId)).find(Boolean);
      if (!first || input.sycdCode) return original(input, ...rest);

      const ref = productRefs.get(first.sycdCode);
      const lines = [{ lineId: 'l1', ...first, qtyPerUnit: 1 }];
      (input.lines || []).forEach((line, index) => {
        const entry = bySalesMaterialId.get(line.materialId);
        if (entry && entry.ecCode !== first.ecCode) lines.push({ lineId: `l${index + 2}`, ecCode: entry.ecCode, variantId: entry.variantId, qtyPerUnit: 1 });
      });
      await ref.update({ lines: lines.map(({ lineId, ecCode, variantId, qtyPerUnit }) => ({ lineId, ecCode, variantId, qtyPerUnit })) });
      return original({ ...input, sycdCode: first.sycdCode }, ...rest);
    };
  };

  return { register, patchCreate };
};
