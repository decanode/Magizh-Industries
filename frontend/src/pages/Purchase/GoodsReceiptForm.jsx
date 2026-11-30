import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, PackageCheck } from 'lucide-react';
import { BomShell, ErrorBox } from '../Bom/BomShell';
import { purchaseApi, newKey, describeError } from './purchaseApi';
import '../../styles/pageStyles/Purchase/Purchase.css';

const todayIso = () => new Date().toISOString().slice(0, 10);
const round3 = (value) => Math.round(value * 1000) / 1000;
const decimals = (text) => /^\d*\.?\d{0,3}$/.test(text);

// Record the supplier's delivery challan against an order. Receiving adds the goods to stock.
const GoodsReceiptForm = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const { id } = useParams();
  const [order, setOrder] = useState(null);
  const [quantities, setQuantities] = useState({});
  const [supplierDcNumber, setSupplierDcNumber] = useState('');
  const [supplierDcDate, setSupplierDcDate] = useState(todayIso());
  const [receivedDate, setReceivedDate] = useState(todayIso());
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(newKey());
  const savingRef = useRef(false);

  useEffect(() => {
    purchaseApi(`/orders/${id}`).then(({ item }) => {
      setOrder(item);
      // start with everything still open
      setQuantities(Object.fromEntries(item.lines.map((line) => [line.lineNo, String(round3(line.quantity - (line.receivedQty || 0)))])));
    }).catch((err) => setError(err.message));
  }, [id]);

  const save = async () => {
    const chosen = order.lines.map((line) => ({ lineNo: line.lineNo, quantity: Number(quantities[line.lineNo]) || 0 })).filter((line) => line.quantity > 0);
    if (!supplierDcNumber.trim()) { setError("Enter the supplier's delivery challan number"); return; }
    if (chosen.length === 0) { setError('Enter the quantity received for at least one material'); return; }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const { item } = await purchaseApi(`/orders/${id}/receipts`, {
        method: 'POST', key: keyRef.current,
        body: { lines: chosen, supplierDcNumber, supplierDcDate, receivedDate, vehicleNumber, notes }
      });
      navigate(`/purchase/receipts/${item.id}`, { replace: true });
    } catch (err) {
      setError(describeError(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (!order) return <BomShell isAdmin={isAdmin} title="Receive goods">{error ? <ErrorBox message={error} /> : <p className="em-muted">Loading...</p>}</BomShell>;

  return (
    <BomShell isAdmin={isAdmin} title={`Receive goods - ${order.poNumber}`}>
      <ErrorBox message={error} />
      <section className="em-section">
        <h3>Supplier delivery challan</h3>
        <p className="em-muted">{order.supplier.code} - {order.supplier.name}. The received quantities are added to stock.</p>
        <div className="pu-grid">
          <label>Supplier DC number *<input value={supplierDcNumber} maxLength={40} onChange={(e) => setSupplierDcNumber(e.target.value)} /></label>
          <label>Supplier DC date<input type="date" value={supplierDcDate} max={todayIst()} onChange={(e) => setSupplierDcDate(e.target.value)} /></label>
          <label>Received on<input type="date" value={receivedDate} max={todayIst()} onChange={(e) => setReceivedDate(e.target.value)} /></label>
          <label>Vehicle number<input value={vehicleNumber} maxLength={20} onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())} /></label>
        </div>
      </section>

      <section className="em-section">
        <h3>Quantities received</h3>
        <div className="em-table-wrap">
          <table className="em-table">
            <thead><tr><th>#</th><th>Material</th><th className="bom-right">Ordered</th><th className="bom-right">Already received</th><th className="bom-right">Open</th><th className="bom-right">Receive now</th></tr></thead>
            <tbody>
              {order.lines.map((line) => {
                const open = round3(line.quantity - (line.receivedQty || 0));
                return (
                  <tr key={line.lineNo}>
                    <td>{line.lineNo}</td>
                    <td><strong>{line.materialCode}</strong> <span className="bom-muted-small">{line.materialName}</span></td>
                    <td className="bom-right">{line.quantity} {line.unit}</td>
                    <td className="bom-right">{line.receivedQty || 0}</td>
                    <td className="bom-right">{open}</td>
                    <td className="bom-right">
                      <input className="pu-qty" inputMode="decimal" disabled={open <= 0} value={quantities[line.lineNo] ?? ''} onChange={(e) => decimals(e.target.value) && setQuantities((current) => ({ ...current, [line.lineNo]: e.target.value }))} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <label className="pu-block">Notes<textarea className="pu-notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      </section>

      <div className="em-toolbar">
        <button type="button" className="em-secondary-btn" onClick={() => navigate(`/purchase/orders/${id}`)}><ArrowLeft size={18} /> Back to order</button>
        <button type="button" className="em-primary-btn" disabled={saving} onClick={save}><PackageCheck size={18} /> {saving ? 'Saving...' : 'Receive into stock'}</button>
      </div>
    </BomShell>
  );
};

// today's date for the date pickers' upper limit
function todayIst() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

export default GoodsReceiptForm;
