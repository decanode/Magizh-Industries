const { db } = require('../config/firebase');

const roundQty = (value) => Math.round((value + Number.EPSILON) * 1000) / 1000;

// The one place that knows the stock rules of contract section 3.
//  - EC balance of variant V = rows tagged V, plus untagged rows only when V is the single active variant of the EC.
//  - With 2+ active variants untagged rows are "unassigned" and count for nobody.
//  - Raw materials: every ledger row for the code counts (variantId is ignored).
// Readers may be a Firestore transaction (so the result still holds at commit) or null (plain read).
class BomStockService {
  static signed(row) {
    const amount = parseFloat(row.quantity) || 0;
    return row.entryType === 'Credit' ? amount : row.entryType === 'Debit' ? -amount : 0;
  }

  static rawBalance(rows) {
    return roundQty(rows.reduce((sum, row) => sum + BomStockService.signed(row), 0));
  }

  // rows: ledger rows of ONE EC; activeVariantIds: ids of the EC's active variants
  static variantBalances(rows, activeVariantIds) {
    const byVariant = {};
    let untagged = 0;
    for (const row of rows) {
      const amount = BomStockService.signed(row);
      const tag = row.variantId || '';
      if (tag) byVariant[tag] = (byVariant[tag] || 0) + amount;
      else untagged += amount;
    }
    const result = {};
    for (const id of activeVariantIds) result[id] = byVariant[id] || 0;
    let unassigned = 0;
    if (activeVariantIds.length === 1) result[activeVariantIds[0]] += untagged;
    else unassigned = untagged;
    // tagged rows of variants that are no longer active are still reported so a single variant can be looked up
    for (const id of Object.keys(byVariant)) if (!(id in result)) result[id] = byVariant[id];
    Object.keys(result).forEach((id) => { result[id] = roundQty(result[id]); });
    return { byVariant: result, unassigned: roundQty(unassigned) };
  }

  static variantBalance(rows, variantId, activeVariantIds) {
    return BomStockService.variantBalances(rows, activeVariantIds).byVariant[variantId] || 0;
  }

  static async read(reader, query) {
    return reader ? reader.get(query) : query.get();
  }

  static async ledgerRows(materialCode, reader = null) {
    const snapshot = await BomStockService.read(reader, db.collection('Stock_Entry').where('materialCode', '==', materialCode));
    return snapshot.docs.map((doc) => doc.data());
  }

  static async activeVariantIds(ecCode, reader = null) {
    const snapshot = await BomStockService.read(
      reader,
      db.collection('bom_variants').where('ecCode', '==', ecCode).where('status', '==', 'active')
    );
    return snapshot.docs.map((doc) => doc.id).sort();
  }

  // Ledger rows for many codes at once (non-transactional), grouped by code.
  static async ledgerRowsByCodes(codes) {
    const unique = [...new Set(codes)];
    const grouped = new Map(unique.map((code) => [code, []]));
    for (let i = 0; i < unique.length; i += 30) {
      const chunk = unique.slice(i, i + 30);
      const snapshot = await db.collection('Stock_Entry').where('materialCode', 'in', chunk).get();
      snapshot.forEach((doc) => {
        const data = doc.data();
        grouped.get(data.materialCode)?.push({ entryType: data.entryType, quantity: data.quantity, variantId: data.variantId || '' });
      });
    }
    return grouped;
  }

  // Balance of one variant (transactional when a reader is given).
  static async balanceOfVariant(ecCode, variantId, reader = null) {
    const [rows, activeIds] = await Promise.all([
      BomStockService.ledgerRows(ecCode, reader),
      BomStockService.activeVariantIds(ecCode, reader)
    ]);
    return BomStockService.variantBalance(rows, variantId, activeIds);
  }

  // For the stock entry screen: { materialCode, hasVariants, variants:[{variantId,label,balance}], unassigned }
  static async variantsForMaterial(materialCode) {
    const snapshot = await db.collection('bom_variants').where('ecCode', '==', materialCode).where('status', '==', 'active').get();
    const variants = snapshot.docs.map((doc) => ({ variantId: doc.id, label: doc.data().label, variantNo: doc.data().variantNo }));
    variants.sort((a, b) => a.variantNo - b.variantNo);
    if (!variants.length) return { materialCode, hasVariants: false, variants: [], unassigned: 0 };
    const rows = await BomStockService.ledgerRows(materialCode);
    const { byVariant, unassigned } = BomStockService.variantBalances(rows, variants.map((v) => v.variantId));
    return {
      materialCode,
      hasVariants: true,
      variants: variants.map((v) => ({ variantId: v.variantId, label: v.label, balance: byVariant[v.variantId] || 0 })),
      unassigned
    };
  }
}

module.exports = BomStockService;
