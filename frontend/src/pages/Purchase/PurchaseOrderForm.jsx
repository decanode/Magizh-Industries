import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Plus, Trash2, Save, ArrowLeft, Printer, Eye, PackageCheck } from 'lucide-react';
import PartySelect from '../../components/PartySelect';
import { BomShell, ErrorBox } from '../Bom/BomShell';
import { purchaseApi, newKey, formatMoney, formatDate, openPdf, describeError, statusTone } from './purchaseApi';
import { Stepper, ReasonPopup, TotalsBox, History } from './PurchaseParts';
import '../../styles/pageStyles/Purchase/Purchase.css';

const todayIso = () => new Date().toISOString().slice(0, 10);
const emptyLine = () => ({ key: crypto.randomUUID(), materialId: '', quantity: '', unitPrice: '' });
const gstOf = (m) => (parseFloat(m?.igst) > 0 ? parseFloat(m.igst) : (parseFloat(m?.cgst) || 0) + (parseFloat(m?.sgst) || 0));
const decimals = (text, places) => new RegExp(`^\\d*\\.?\\d{0,${places}}$`).test(text);

// Create, change and follow one purchase order. A supplier can only be ordered the materials linked to it.
const PurchaseOrderForm = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const { id } = useParams();
  const isNew = !id;
  const [order, setOrder] = useState(null);
  const [supplierId, setSupplierId] = useState('');
  const [materials, setMaterials] = useState([]);
  const [materialsLoading, setMaterialsLoading] = useState(false);
  const [supplierState, setSupplierState] = useState('');
  const [orderDate, setOrderDate] = useState(todayIso());
  const [expectedDate, setExpectedDate] = useState('');
  const [paymentTermsDays, setPaymentTermsDays] = useState('30');
  const [taxType, setTaxType] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([emptyLine()]);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [popup, setPopup] = useState(null); // 'cancel' | 'close'
  const [linked, setLinked] = useState({ receipts: [], invoices: [], accounting: [] });
  const keyRef = useRef(newKey());
  const savingRef = useRef(false);

  const loadMaterials = async (forSupplier) => {
    if (!forSupplier) { setMaterials([]); return; }
    setMaterialsLoading(true);
    try {
      const data = await purchaseApi(`/orders/materials?supplierId=${encodeURIComponent(forSupplier)}`);
      setMaterials(data.items);
      setSupplierState(data.supplierState);
      return data;
    } catch (err) {
      setError(err.message);
    } finally {
      setMaterialsLoading(false);
    }
  };

  const fillFromOrder = (item) => {
    setOrder(item);
    setSupplierId(item.supplierId);
    setOrderDate(item.orderDate);
    setExpectedDate(item.expectedDate || '');
    setPaymentTermsDays(String(item.paymentTermsDays));
    setTaxType(item.taxType);
    setNotes(item.notes || '');
    setLines(item.lines.map((line) => ({ key: crypto.randomUUID(), materialId: line.materialId, quantity: String(line.quantity), unitPrice: String(line.unitPrice) })));
  };

  const loadLinked = async (item) => {
    try {
      const [receipts, invoices, accounting] = await Promise.all([
        purchaseApi(`/receipts?purchaseOrderId=${item.id}&pageSize=50`),
        purchaseApi(`/invoices?search=${encodeURIComponent(item.poNumber)}&pageSize=50`),
        purchaseApi(`/accounting?search=${encodeURIComponent(item.poNumber)}&pageSize=50`)
      ]);
      setLinked({ receipts: receipts.items, invoices: invoices.items, accounting: accounting.items });
    } catch {
      // the linked list is a convenience; the order itself still works
    }
  };

  useEffect(() => {
    if (isNew) return;
    let cancelled = false;
    purchaseApi(`/orders/${id}`)
      .then(async ({ item }) => {
        if (cancelled) return;
        fillFromOrder(item);
        await loadMaterials(item.supplierId);
        loadLinked(item);
      })
      .catch((err) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickSupplier = async (party) => {
    if (lines.some((line) => line.materialId) && !window.confirm('Changing the supplier clears the materials already added. Continue?')) return;
    setSupplierId(party.id);
    setLines([emptyLine()]);
    const data = await loadMaterials(party.id);
    if (data) setPaymentTermsDays(String(data.supplierPaymentTermsDays));
  };

  const materialById = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);
  const received = Boolean(order && order.lines.some((line) => line.receivedQty > 0));
  const locked = Boolean(order && (order.status === 'Cancelled' || order.status === 'Complete'));
  const effectiveTax = taxType || (supplierState.trim().toLowerCase() === 'tamil nadu' ? 'INTRA' : 'INTER');

  const estimate = useMemo(() => {
    let subtotal = 0;
    let tax = 0;
    lines.forEach((line) => {
      const material = materialById.get(line.materialId);
      const amount = (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0);
      subtotal += amount;
      tax += (amount * gstOf(material)) / 100;
    });
    const half = tax / 2;
    return effectiveTax === 'INTER'
      ? { subtotal, cgst: 0, sgst: 0, igst: tax, grandTotal: subtotal + tax }
      : { subtotal, cgst: half, sgst: half, igst: 0, grandTotal: subtotal + tax };
  }, [lines, materialById, effectiveTax]);

  const updateLine = (key, patch) => setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  const chooseMaterial = (key, materialId) => {
    const material = materialById.get(materialId);
    updateLine(key, { materialId, unitPrice: material ? String(material.unitPrice) : '' });
  };

  const problem = () => {
    if (!supplierId) return 'Select a supplier first';
    const used = lines.filter((line) => line.materialId || line.quantity || line.unitPrice);
    if (used.length === 0) return 'Add at least one material';
    for (const [index, line] of used.entries()) {
      if (!line.materialId) return `Line ${index + 1}: select a material`;
      if (!(Number(line.quantity) > 0)) return `Line ${index + 1}: enter a quantity above 0`;
      if (line.unitPrice === '' || !(Number(line.unitPrice) >= 0)) return `Line ${index + 1}: enter the price`;
    }
    return '';
  };

  const save = async () => {
    const issue = problem();
    if (issue) { setError(issue); return; }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    setMessage('');
    const body = {
      supplierId, orderDate, expectedDate, paymentTermsDays: Number(paymentTermsDays), taxType: taxType || undefined, notes,
      lines: lines.filter((line) => line.materialId).map((line) => ({ materialId: line.materialId, quantity: Number(line.quantity), unitPrice: Number(line.unitPrice) })),
      ...(order ? { version: order.version } : {})
    };
    try {
      if (isNew) {
        const { item } = await purchaseApi('/orders', { method: 'POST', body, key: keyRef.current });
        navigate(`/purchase/orders/${item.id}`, { replace: true });
      } else {
        const { item } = await purchaseApi(`/orders/${id}`, { method: 'PUT', body });
        fillFromOrder(item);
        setMessage('Saved.');
        loadLinked(item);
      }
    } catch (err) {
      setError(describeError(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const runAction = async (path, reason) => {
    setPopup(null);
    setSaving(true);
    setError('');
    try {
      const { item } = await purchaseApi(`/orders/${id}/${path}`, { method: 'POST', body: { reason } });
      fillFromOrder(item);
      loadLinked(item);
      setMessage(path === 'cancel' ? 'Order cancelled.' : 'Open balance closed.');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  const showPdf = (print) => openPdf(`/purchase/orders/${id}/pdf`, { print }).catch((err) => setError(err.message));
  const readOnly = !isNew && locked;
  const title = isNew ? 'New Purchase Order' : order ? `Purchase Order ${order.poNumber}` : 'Purchase Order';

  if (loading) return <BomShell isAdmin={isAdmin} title={title}><p className="em-muted">Loading...</p></BomShell>;

  return (
    <BomShell isAdmin={isAdmin} title={title}>
      {order && (
        <div className="pu-head">
          <Stepper status={order.status} />
          <span className={`em-status ${statusTone(order.status)}`}>{order.status}</span>
        </div>
      )}
      {order?.cancelReason && <div className="bom-banner">Cancelled. Reason: {order.cancelReason}</div>}
      <ErrorBox message={error} />
      {message && <div className="bom-banner ok">{message}</div>}

      <section className="em-section">
        <h3>Supplier</h3>
        <div className="pu-grid">
          <label className="pu-span">
            Supplier *
            {isNew ? (
              <PartySelect kind="suppliers" value={supplierId} emptyLabel="Choose a supplier" onChange={pickSupplier} />
            ) : (
              <input value={`${order.supplier.code} - ${order.supplier.name}`} disabled />
            )}
          </label>
          {order && (
            <div className="pu-supplier-card pu-span">
              {[order.supplier.address, [order.supplier.city, order.supplier.pincode].filter(Boolean).join(' - '), order.supplier.state].filter(Boolean).join(', ')}
              {order.supplier.gstin && <> · GSTIN {order.supplier.gstin}</>}
            </div>
          )}
          <label>Order date<input type="date" value={orderDate} disabled={!isNew} max={todayIso()} onChange={(e) => setOrderDate(e.target.value)} /></label>
          <label>Expected delivery<input type="date" value={expectedDate} disabled={readOnly} onChange={(e) => setExpectedDate(e.target.value)} /></label>
          <label>Payment terms (days)<input inputMode="numeric" value={paymentTermsDays} disabled={readOnly} onChange={(e) => /^\d{0,3}$/.test(e.target.value) && setPaymentTermsDays(e.target.value)} /></label>
          <label>
            GST type
            <select value={effectiveTax} disabled={readOnly || received} onChange={(e) => setTaxType(e.target.value)}>
              <option value="INTRA">CGST + SGST (same state)</option>
              <option value="INTER">IGST (other state)</option>
            </select>
          </label>
        </div>
      </section>

      <section className="em-section">
        <h3>Materials</h3>
        {supplierId && !materialsLoading && materials.length === 0 && (
          <p className="bom-banner">No materials are linked to this supplier yet. Add them under BOM &gt; Supplier Prices, or choose the supplier in the Material Master.</p>
        )}
        {!supplierId && isNew && <p className="em-muted">Choose a supplier to see the materials it supplies.</p>}
        <div className="em-table-wrap">
          <table className="em-table pu-lines">
            <thead><tr><th>#</th><th>Material</th><th className="bom-right">Quantity</th><th className="bom-right">Unit price</th><th className="bom-right">GST %</th><th className="bom-right">Line total</th>{order && <th className="bom-right">Received</th>}<th></th></tr></thead>
            <tbody>
              {lines.map((line, index) => {
                const material = materialById.get(line.materialId);
                const rate = gstOf(material);
                const amount = (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0);
                const orderLine = order?.lines.find((entry) => entry.materialId === line.materialId);
                const taken = new Set(lines.filter((other) => other.key !== line.key).map((other) => other.materialId));
                return (
                  <tr key={line.key}>
                    <td>{index + 1}</td>
                    <td>
                      <select value={line.materialId} disabled={readOnly || received || !supplierId} onChange={(e) => chooseMaterial(line.key, e.target.value)}>
                        <option value="">{materialsLoading ? 'Loading...' : 'Select a material'}</option>
                        {materials.filter((m) => !taken.has(m.id)).map((m) => (
                          <option key={m.id} value={m.id}>{m.materialCode} - {m.materialName} ({m.unit})</option>
                        ))}
                      </select>
                      {material && <div className="bom-muted-small">Cat {material.catNo || '-'} · in stock {material.inStock} · price from {material.priceSource}</div>}
                    </td>
                    <td className="bom-right"><input inputMode="decimal" value={line.quantity} disabled={readOnly || received} onChange={(e) => decimals(e.target.value, 3) && updateLine(line.key, { quantity: e.target.value })} /></td>
                    <td className="bom-right"><input inputMode="decimal" value={line.unitPrice} disabled={readOnly} onChange={(e) => decimals(e.target.value, 2) && updateLine(line.key, { unitPrice: e.target.value })} /></td>
                    <td className="bom-right">{material ? rate : '-'}</td>
                    <td className="bom-right bom-nowrap">{formatMoney(amount + (amount * rate) / 100)}</td>
                    {order && <td className="bom-right">{orderLine ? `${orderLine.receivedQty || 0} / ${orderLine.quantity}` : '-'}</td>}
                    <td>
                      {!readOnly && !received && (
                        <button type="button" className="sp-icon-btn danger" title="Remove line" aria-label="Remove line" onClick={() => setLines((current) => (current.length === 1 ? [emptyLine()] : current.filter((l) => l.key !== line.key)))}>
                          <Trash2 size={16} />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!readOnly && !received && (
          <div className="em-toolbar">
            <button type="button" className="em-secondary-btn" disabled={!supplierId} onClick={() => setLines((current) => [...current, emptyLine()])}><Plus size={16} /> Add material</button>
          </div>
        )}
        <TotalsBox totals={order && !saving ? (order.totals) : estimate} taxType={effectiveTax} />
        {!order && <p className="bom-muted-small">Estimate. The final amounts are worked out when you save.</p>}
      </section>

      <section className="em-section">
        <h3>Comments or special instructions</h3>
        <textarea className="pu-notes" rows={3} maxLength={500} value={notes} disabled={readOnly} onChange={(e) => setNotes(e.target.value)} placeholder="Printed on the purchase order" />
      </section>

      <div className="em-toolbar">
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/purchase/orders')}><ArrowLeft size={18} /> Back to list</button>
        {!readOnly && <button type="button" className="em-primary-btn" disabled={saving} onClick={save}><Save size={18} /> {saving ? 'Saving...' : isNew ? 'Create purchase order' : 'Save changes'}</button>}
        {order && (
          <>
            <button type="button" className="em-secondary-btn" onClick={() => showPdf(false)}><Eye size={18} /> View PDF</button>
            <button type="button" className="em-secondary-btn" onClick={() => showPdf(true)}><Printer size={18} /> Print</button>
            {['Open', 'In Receipt'].includes(order.status) && (
              <button type="button" className="em-primary-btn" onClick={() => navigate(`/purchase/orders/${id}/receive`)}><PackageCheck size={18} /> Receive goods</button>
            )}
            {order.status === 'In Receipt' && <button type="button" className="em-secondary-btn" onClick={() => setPopup('close')}>Close open balance</button>}
            {order.status === 'Open' && <button type="button" className="bom-small-btn danger" onClick={() => setPopup('cancel')}>Cancel order</button>}
          </>
        )}
      </div>

      {order && (
        <section className="em-section">
          <h3>Linked documents</h3>
          {linked.receipts.length + linked.invoices.length + linked.accounting.length === 0 ? (
            <p className="em-muted">Nothing yet. Receive goods to start the flow.</p>
          ) : (
            <div className="em-table-wrap">
              <table className="em-table">
                <thead><tr><th>Type</th><th>Number</th><th>Date</th><th className="bom-right">Amount (₹)</th><th>Status</th></tr></thead>
                <tbody>
                  {linked.receipts.map((r) => (
                    <tr key={r.id} className="em-clickable" onClick={() => navigate(`/purchase/receipts/${r.id}`)}>
                      <td>Goods receipt</td><td className="em-code">{r.grnNumber}</td><td>{formatDate(r.receivedDate)}</td><td className="bom-right">{formatMoney(r.totals?.grandTotal)}</td>
                      <td>{r.status === 'Cancelled' ? 'Cancelled' : r.invoiceId ? 'Invoiced' : 'To invoice'}</td>
                    </tr>
                  ))}
                  {linked.invoices.filter((i) => i.purchaseOrderId === id).map((i) => (
                    <tr key={i.id} className="em-clickable" onClick={() => navigate(`/purchase/invoices/${i.id}`)}>
                      <td>Invoice</td><td className="em-code">{i.invoiceNumber}</td><td>{formatDate(i.supplierInvoiceDate)}</td><td className="bom-right">{formatMoney(i.totals?.grandTotal)}</td>
                      <td>{i.status === 'Issued' ? 'To account' : i.status}</td>
                    </tr>
                  ))}
                  {linked.accounting.filter((a) => a.purchaseOrderId === id).map((a) => (
                    <tr key={a.id} className="em-clickable" onClick={() => navigate(`/purchase/accounting/${a.id}`)}>
                      <td>Accounting</td><td className="em-code">{a.adNumber}</td><td>{formatDate(a.postingDate)}</td><td className="bom-right">{formatMoney(a.totals?.debit)}</td><td>{a.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <History history={order.history} />
        </section>
      )}

      <ReasonPopup isOpen={popup === 'cancel'} title="Cancel purchase order" message="No goods have been received. The order stays on record as cancelled." confirmText="Cancel order" onClose={() => setPopup(null)} onConfirm={(reason) => runAction('cancel', reason)} />
      <ReasonPopup isOpen={popup === 'close'} title="Close open balance" message="The order is reduced to what has already been received. The rest will not be delivered." confirmText="Close balance" onClose={() => setPopup(null)} onConfirm={(reason) => runAction('close-balance', reason)} />
    </BomShell>
  );
};

export default PurchaseOrderForm;
