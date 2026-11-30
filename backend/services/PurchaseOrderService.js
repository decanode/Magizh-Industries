const { db } = require('../config/firebase');
const { financialYearOf, todayIst, allocateDocumentNumber } = require('../utils/documentNumber');
const { priceOrder, priceLines, taxTypeForState } = require('../utils/salesOrderPricing');
const { derivePurchaseStatus } = require('../utils/purchaseStatus');
const { statusOf } = require('../utils/supplierPrice');
const {
  PURCHASE_FLOW, QUANTITY_EPSILON, roundQuantity, PurchaseError, by, collections, isIsoDate, requireKey, supplierSnapshot
} = require('./PurchaseCommon');

// Purchase orders for raw materials. Stock does not move here - it moves when goods are received.
// A supplier can only be ordered the materials linked to it: those with a price record for that supplier, or whose
// main supplier in the material master is that supplier.
class PurchaseOrderService {
  // --- supplier and materials ----------------------------------------------------------------------------

  async resolveSupplier(supplierId) {
    const id = String(supplierId || 'missing');
    const snapshot = await collections.suppliers().doc(id).get();
    if (!snapshot.exists) {
      const archived = await db.collection('suppliers_archive').doc(id).get();
      if (archived.exists) throw new PurchaseError('LOCKED', 'This supplier has been archived. Restore the supplier before creating or changing its orders.');
      throw new PurchaseError('VALIDATION', 'Select a supplier');
    }
    return { id: snapshot.id, ...snapshot.data() };
  }

  // Raw materials this supplier may be ordered, each with the price to start from.
  async supplierMaterials(supplierId) {
    const [materialSnapshot, priceSnapshot, ledgerSnapshot] = await Promise.all([
      collections.materials().where('materialFlow', '==', PURCHASE_FLOW).get(),
      collections.supplierPrices().where('supplierId', '==', supplierId).get(),
      collections.ledger().get()
    ]);

    const balances = {};
    ledgerSnapshot.forEach((doc) => {
      const { materialCode, entryType, quantity } = doc.data();
      const amount = parseFloat(quantity) || 0;
      balances[materialCode] = (balances[materialCode] || 0) + (entryType === 'Credit' ? amount : entryType === 'Debit' ? -amount : 0);
    });

    // best price record per material for this supplier: current, else upcoming (expired ones do not count)
    const priceByCode = new Map();
    priceSnapshot.docs.map((d) => d.data()).filter((r) => r.active !== false && statusOf(r) !== 'expired').forEach((record) => {
      const held = priceByCode.get(record.materialCode);
      if (!held || (statusOf(held) !== 'current' && statusOf(record) === 'current')) priceByCode.set(record.materialCode, record);
    });

    return materialSnapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((material) => !['archived', 'deleted'].includes(material.status))
      .filter((material) => priceByCode.has(String(material.materialCode)) || material.supplierId === supplierId)
      .map((material) => {
        const record = priceByCode.get(String(material.materialCode));
        const fallback = parseFloat(material.costPerItem) || 0;
        return {
          id: material.id,
          materialCode: material.materialCode,
          materialName: material.materialName,
          catNo: material.catNo || '',
          hsnCode: material.hsnCode || '',
          unit: material.unit || 'EA',
          unitPrice: Math.round((record ? record.price : fallback) * 100) / 100,
          priceSource: record ? 'Supplier price' : 'Material master',
          supplierMaterialNo: record?.supplierMaterialNo || '',
          cgst: material.cgst || '',
          sgst: material.sgst || '',
          igst: material.igst || '',
          inStock: Math.max(0, Math.round((balances[material.materialCode] || 0) * 1000) / 1000)
        };
      })
      .sort((a, b) => String(a.materialCode).localeCompare(String(b.materialCode), undefined, { numeric: true }));
  }

  async resolveLines(inputLines, supplier) {
    if (!Array.isArray(inputLines) || inputLines.length === 0) throw new PurchaseError('VALIDATION', 'Add at least one material');
    const allowed = new Map((await this.supplierMaterials(supplier.id)).map((item) => [item.id, item]));

    const seen = new Set();
    const lines = [];
    for (const [index, input] of inputLines.entries()) {
      const quantity = Number(input.quantity);
      const unitPrice = Number(input.unitPrice);
      if (!(quantity > 0) || roundQuantity(quantity) !== quantity) {
        throw new PurchaseError('VALIDATION', `Line ${index + 1}: quantity must be greater than 0 (up to 3 decimals)`);
      }
      if (!(unitPrice >= 0) || Math.round(unitPrice * 100) / 100 !== unitPrice) {
        throw new PurchaseError('VALIDATION', `Line ${index + 1}: price must be a valid amount`);
      }
      const snapshot = await collections.materials().doc(String(input.materialId || 'missing')).get();
      if (!snapshot.exists) throw new PurchaseError('VALIDATION', `Line ${index + 1}: select a material`);
      const material = { id: snapshot.id, ...snapshot.data() };
      if (material.materialFlow !== PURCHASE_FLOW) throw new PurchaseError('VALIDATION', `${material.materialName} is not a raw material and cannot be purchased here`);
      if (!allowed.has(material.id)) {
        throw new PurchaseError('VALIDATION', `${material.materialName} is not supplied by ${supplier.name}. Link it to this supplier first (Supplier Prices).`);
      }
      if (seen.has(material.id)) throw new PurchaseError('VALIDATION', `${material.materialName} is added twice - combine it into one line`);
      seen.add(material.id);
      lines.push({ material, quantity, unitPrice });
    }
    return lines;
  }

  buildBody(input, supplier, resolvedLines) {
    const taxType = ['INTRA', 'INTER'].includes(input.taxType) ? input.taxType : taxTypeForState(supplier.state);
    for (const { material } of resolvedLines) {
      const hasRate = (parseFloat(material.igst) || 0) + (parseFloat(material.cgst) || 0) + (parseFloat(material.sgst) || 0) > 0;
      if (!hasRate) throw new PurchaseError('VALIDATION', `${material.materialName} has no GST rate in the material master`);
    }
    const { lines, totals } = priceOrder(resolvedLines, taxType);
    const terms = Number(input.paymentTermsDays);
    return {
      supplierId: supplier.id,
      supplier: supplierSnapshot(supplier),
      taxType,
      orderDate: isIsoDate(input.orderDate) ? input.orderDate : todayIst(),
      expectedDate: isIsoDate(input.expectedDate) ? input.expectedDate : '',
      paymentTermsDays: Number.isInteger(terms) && terms >= 0 && terms <= 120 ? terms : Number(supplier.paymentTermsDays) || 30,
      notes: String(input.notes || '').trim().slice(0, 500),
      lines,
      totals
    };
  }

  // --- create --------------------------------------------------------------------------------------------

  async create(input, actor, idempotencyKey) {
    requireKey(idempotencyKey);
    const supplier = await this.resolveSupplier(input.supplierId);
    const body = this.buildBody(input, supplier, await this.resolveLines(input.lines, supplier));
    const orderRef = collections.orders().doc();
    const requestRef = collections.requests().doc(`po-${idempotencyKey}`);
    const financialYear = financialYearOf(body.orderDate);

    return db.runTransaction(async (transaction) => {
      const replay = await transaction.get(requestRef);
      if (replay.exists) return { ...replay.data().result, replayed: true };
      const numbering = await allocateDocumentNumber(db, transaction, 'PO', financialYear);

      const now = new Date().toISOString();
      const order = {
        ...body,
        id: orderRef.id,
        poNumber: numbering.documentNumber,
        financialYear,
        status: 'Open',
        version: 1,
        history: [{ at: now, by: by(actor), action: 'Created' }],
        createdAt: now, createdBy: by(actor), updatedAt: now, updatedBy: by(actor)
      };
      order.lines = order.lines.map((line) => ({ ...line, receivedQty: 0, invoicedQty: 0, accountedQty: 0 }));

      numbering.commit();
      transaction.set(orderRef, order);
      transaction.set(requestRef, { result: order, timestamp: now });
      return order;
    });
  }

  // --- read ----------------------------------------------------------------------------------------------

  async getById(id) {
    const snapshot = await collections.orders().doc(String(id)).get();
    return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  }

  async list({ search = '', status = 'all' } = {}) {
    const snapshot = await collections.orders().get();
    const term = search.trim().toLowerCase();
    return snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((order) => status === 'all' || order.status === status)
      .filter((order) => !term || [order.poNumber, order.supplier?.name, order.supplier?.code].some((value) => String(value || '').toLowerCase().includes(term)))
      .map(({ lines, history, ...summary }) => ({ ...summary, lineCount: lines.length }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  // --- change --------------------------------------------------------------------------------------------

  // Before the first receipt everything can change. After that only prices, dates and notes. The supplier never changes.
  async update(id, input, actor) {
    const existing = await this.getById(id);
    if (!existing) throw new PurchaseError('NOT_FOUND', 'Purchase order not found');
    const supplier = await this.resolveSupplier(existing.supplierId);
    const received = existing.lines.some((line) => line.receivedQty > 0);
    const resolvedLines = await this.resolveLines(input.lines, supplier);

    if (received) {
      const sameShape = resolvedLines.length === existing.lines.length && resolvedLines.every(({ material, quantity }) => {
        const old = existing.lines.find((line) => line.materialId === material.id);
        return old && old.quantity === quantity;
      });
      if (!sameShape) throw new PurchaseError('LOCKED', 'Goods have already been received, so only prices, dates and notes can change');
    }

    const body = this.buildBody({ ...input, taxType: received ? existing.taxType : input.taxType }, supplier, resolvedLines);
    const numberByMaterial = Object.fromEntries(existing.lines.map((line) => [line.materialId, line.lineNo]));
    let nextLineNo = Math.max(0, ...existing.lines.map((line) => line.lineNo)) + 1;
    body.lines = body.lines.map((line) => ({ ...line, lineNo: numberByMaterial[line.materialId] ?? nextLineNo++ }));
    const orderRef = collections.orders().doc(String(id));

    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(orderRef);
      if (!snapshot.exists) throw new PurchaseError('NOT_FOUND', 'Purchase order not found');
      const current = { id, ...snapshot.data() };
      if (current.status === 'Cancelled') throw new PurchaseError('LOCKED', 'A cancelled order cannot be changed');
      if (Number(input.version) !== current.version) throw new PurchaseError('CONFLICT', 'This order was changed by someone else. Reload it and try again.');

      const priceLocked = body.lines.find((line) => {
        const old = current.lines.find((entry) => entry.materialId === line.materialId);
        return old && old.invoicedQty > 0 && old.unitPrice !== line.unitPrice;
      });
      if (priceLocked) throw new PurchaseError('LOCKED', `${priceLocked.materialName} has been invoiced, so its price can no longer change`);
      if (current.lines.some((line) => line.receivedQty > 0) && body.taxType !== current.taxType) {
        throw new PurchaseError('LOCKED', 'Goods have already been received, so the GST type can no longer change');
      }

      const now = new Date().toISOString();
      const mergedLines = body.lines.map((line) => {
        const old = current.lines.find((entry) => entry.materialId === line.materialId);
        return { ...line, receivedQty: old?.receivedQty || 0, invoicedQty: old?.invoicedQty || 0, accountedQty: old?.accountedQty || 0 };
      });
      const updated = {
        ...current, ...body, lines: mergedLines,
        status: derivePurchaseStatus(mergedLines),
        version: current.version + 1,
        history: [...current.history, { at: now, by: by(actor), action: 'Changed' }],
        updatedAt: now, updatedBy: by(actor)
      };
      transaction.set(orderRef, updated);
      return updated;
    });
  }

  async cancel(id, reason, actor) {
    if (!String(reason || '').trim()) throw new PurchaseError('VALIDATION', 'A cancellation reason is required');
    const orderRef = collections.orders().doc(String(id));
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(orderRef);
      if (!snapshot.exists) throw new PurchaseError('NOT_FOUND', 'Purchase order not found');
      const order = { id, ...snapshot.data() };
      if (order.status === 'Cancelled') throw new PurchaseError('LOCKED', 'This order is already cancelled');
      if (order.lines.some((line) => line.receivedQty > 0)) {
        throw new PurchaseError('LOCKED', 'Goods have already been received. Cancel the receipts first, or close the open balance instead.');
      }
      const now = new Date().toISOString();
      const cancelled = {
        ...order, status: 'Cancelled', cancelReason: reason.trim(), cancelledAt: now, version: order.version + 1,
        history: [...order.history, { at: now, by: by(actor), action: 'Cancelled', note: reason.trim() }],
        updatedAt: now, updatedBy: by(actor)
      };
      transaction.set(orderRef, cancelled);
      return cancelled;
    });
  }

  // After a partial receipt the supplier may not send the rest: shrink the order to what was received.
  async closeBalance(id, reason, actor) {
    if (!String(reason || '').trim()) throw new PurchaseError('VALIDATION', 'A reason is required');
    const orderRef = collections.orders().doc(String(id));
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(orderRef);
      if (!snapshot.exists) throw new PurchaseError('NOT_FOUND', 'Purchase order not found');
      const order = { id, ...snapshot.data() };
      if (order.status !== 'In Receipt') throw new PurchaseError('LOCKED', 'Only an order with a partly received balance can be closed short');

      const kept = order.lines.filter((line) => line.receivedQty > 0);
      const repriced = priceLines(kept.map((line) => ({ ...line, quantity: line.receivedQty })), order.taxType);
      const lines = repriced.lines.map((line) => {
        const original = kept.find((entry) => entry.lineNo === line.lineNo);
        return { ...line, receivedQty: original.receivedQty, invoicedQty: original.invoicedQty || 0, accountedQty: original.accountedQty || 0 };
      });
      const now = new Date().toISOString();
      const closed = {
        ...order, lines, totals: repriced.totals, status: derivePurchaseStatus(lines), version: order.version + 1,
        history: [...order.history, { at: now, by: by(actor), action: 'Open balance closed', note: reason.trim() }],
        updatedAt: now, updatedBy: by(actor)
      };
      transaction.set(orderRef, closed);
      return closed;
    });
  }
}

module.exports = PurchaseOrderService;
module.exports.QUANTITY_EPSILON = QUANTITY_EPSILON;
