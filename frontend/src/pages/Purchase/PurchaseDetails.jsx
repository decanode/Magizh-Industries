import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, FileText, BookOpen } from 'lucide-react';
import { BomShell, ErrorBox } from '../Bom/BomShell';
import { purchaseApi, newKey, formatMoney, formatDate, describeError, statusTone } from './purchaseApi';
import { ReasonPopup, LinesTable, History } from './PurchaseParts';
import '../../styles/pageStyles/Purchase/Purchase.css';

const todayIst = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

// Loads one document by id and exposes reload; shared by the three detail screens
const useDocument = (path) => {
  const { id } = useParams();
  const [item, setItem] = useState(null);
  const [error, setError] = useState('');
  const load = () => purchaseApi(`${path}/${id}`).then((data) => { setItem(data.item); setError(''); }).catch((err) => setError(err.message));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return { id, item, setItem, error, setError, reload: load };
};

const Facts = ({ rows }) => (
  <div className="pu-facts">
    {rows.filter(([, value]) => value !== undefined && value !== '' && value !== null).map(([label, value]) => (
      <div key={label}><span>{label}</span><strong>{value}</strong></div>
    ))}
  </div>
);

// --- goods receipt (with "record the supplier's invoice") -------------------------------------------------

export const ReceiptDetail = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const { id, item, error, setError, reload } = useDocument('/receipts');
  const [popup, setPopup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(null);
  const keyRef = useRef(newKey());

  if (!item) return <BomShell isAdmin={isAdmin} title="Goods receipt">{error ? <ErrorBox message={error} /> : <p className="em-muted">Loading...</p>}</BomShell>;

  const openInvoiceForm = () => setForm({
    supplierInvoiceNumber: '', supplierInvoiceDate: todayIst(), paymentTermsDays: String(item.paymentTermsDays),
    prices: Object.fromEntries(item.lines.map((line) => [line.poLineNo, String(line.unitPrice)]))
  });

  const recordInvoice = async () => {
    if (!form.supplierInvoiceNumber.trim()) { setError("Enter the supplier's invoice number"); return; }
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { item: invoice } = await purchaseApi(`/receipts/${id}/invoice`, {
        method: 'POST', key: keyRef.current,
        body: {
          supplierInvoiceNumber: form.supplierInvoiceNumber, supplierInvoiceDate: form.supplierInvoiceDate, paymentTermsDays: form.paymentTermsDays,
          lines: item.lines.map((line) => ({ poLineNo: line.poLineNo, unitPrice: form.prices[line.poLineNo] }))
        }
      });
      navigate(`/purchase/invoices/${invoice.id}`);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (reason) => {
    setPopup(false);
    setBusy(true);
    try {
      await purchaseApi(`/receipts/${id}/cancel`, { method: 'POST', body: { reason } });
      await reload();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const state = item.status === 'Cancelled' ? 'Cancelled' : item.invoiceId ? 'Invoiced' : 'To invoice';
  return (
    <BomShell isAdmin={isAdmin} title={`Goods Receipt ${item.grnNumber}`}>
      <div className="pu-head"><span className={`em-status ${statusTone(item.status === 'Cancelled' ? 'Cancelled' : item.invoiceId ? 'Posted' : 'Created')}`}>{state}</span></div>
      {item.cancelReason && <div className="bom-banner">Cancelled. Reason: {item.cancelReason}</div>}
      <ErrorBox message={error} />
      <section className="em-section">
        <Facts rows={[
          ['Supplier', `${item.supplier.code} - ${item.supplier.name}`], ['Purchase order', item.poNumber], ['Supplier DC', `${item.supplierDcNumber} (${formatDate(item.supplierDcDate)})`],
          ['Received on', formatDate(item.receivedDate)], ['Vehicle', item.vehicleNumber], ['Invoice', item.invoiceNumber], ['Notes', item.notes]
        ]} />
        <LinesTable lines={item.lines} totals={item.totals} taxType={item.taxType} />
      </section>

      {form && (
        <section className="em-section">
          <h3>Record the supplier's invoice</h3>
          <p className="em-muted">Quantities come from this receipt. Correct the price if the supplier billed a different rate.</p>
          <div className="pu-grid">
            <label>Supplier invoice number *<input value={form.supplierInvoiceNumber} maxLength={40} onChange={(e) => setForm({ ...form, supplierInvoiceNumber: e.target.value })} /></label>
            <label>Invoice date<input type="date" value={form.supplierInvoiceDate} max={todayIst()} onChange={(e) => setForm({ ...form, supplierInvoiceDate: e.target.value })} /></label>
            <label>Payment terms (days)<input inputMode="numeric" value={form.paymentTermsDays} onChange={(e) => /^\d{0,3}$/.test(e.target.value) && setForm({ ...form, paymentTermsDays: e.target.value })} /></label>
          </div>
          <div className="em-table-wrap">
            <table className="em-table">
              <thead><tr><th>Material</th><th className="bom-right">Quantity</th><th className="bom-right">Billed price</th></tr></thead>
              <tbody>
                {item.lines.map((line) => (
                  <tr key={line.poLineNo}>
                    <td>{line.materialCode} <span className="bom-muted-small">{line.materialName}</span></td>
                    <td className="bom-right">{line.quantity} {line.unit}</td>
                    <td className="bom-right"><input className="pu-qty" inputMode="decimal" value={form.prices[line.poLineNo]} onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && setForm({ ...form, prices: { ...form.prices, [line.poLineNo]: e.target.value } })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="em-toolbar">
            <button type="button" className="em-primary-btn" disabled={busy} onClick={recordInvoice}>{busy ? 'Saving...' : 'Record invoice'}</button>
            <button type="button" className="em-secondary-btn" disabled={busy} onClick={() => setForm(null)}>Cancel</button>
          </div>
        </section>
      )}

      <div className="em-toolbar">
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/purchase/receipts')}><ArrowLeft size={18} /> Back to list</button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate(`/purchase/orders/${item.purchaseOrderId}`)}>Open purchase order</button>
        {item.status === 'Created' && !item.invoiceId && !form && <button type="button" className="em-primary-btn" onClick={openInvoiceForm}><FileText size={18} /> Record invoice</button>}
        {item.invoiceId && <button type="button" className="em-secondary-btn" onClick={() => navigate(`/purchase/invoices/${item.invoiceId}`)}>Open invoice {item.invoiceNumber}</button>}
        {item.status === 'Created' && !item.invoiceId && <button type="button" className="bom-small-btn danger" onClick={() => setPopup(true)}>Cancel receipt</button>}
      </div>
      <History history={item.history} />
      <ReasonPopup isOpen={popup} title="Cancel goods receipt" message="The goods are taken out of stock again (if they are still there) and the quantity returns to the order." confirmText="Cancel receipt" onClose={() => setPopup(false)} onConfirm={cancel} busy={busy} />
    </BomShell>
  );
};

// --- purchase invoice (with "post accounting document") ----------------------------------------------------

export const PurchaseInvoiceDetail = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const { id, item, error, setError, reload } = useDocument('/invoices');
  const [popup, setPopup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [postingDate, setPostingDate] = useState(todayIst());
  const keyRef = useRef(newKey());

  if (!item) return <BomShell isAdmin={isAdmin} title="Purchase invoice">{error ? <ErrorBox message={error} /> : <p className="em-muted">Loading...</p>}</BomShell>;

  const post = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { item: doc } = await purchaseApi(`/invoices/${id}/accounting`, { method: 'POST', key: keyRef.current, body: { postingDate } });
      navigate(`/purchase/accounting/${doc.id}`);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };
  const cancel = async (reason) => {
    setPopup(false);
    setBusy(true);
    try {
      await purchaseApi(`/invoices/${id}/cancel`, { method: 'POST', body: { reason } });
      await reload();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const label = item.status === 'Issued' ? (item.overdue ? `To account - overdue ${item.daysOverdue}d` : 'To account') : item.status;
  return (
    <BomShell isAdmin={isAdmin} title={`Purchase Invoice ${item.invoiceNumber}`}>
      <div className="pu-head"><span className={`em-status ${item.overdue ? 'overdue' : statusTone(item.status)}`}>{label}</span></div>
      {item.cancelReason && <div className="bom-banner">Cancelled. Reason: {item.cancelReason}</div>}
      <ErrorBox message={error} />
      <section className="em-section">
        <Facts rows={[
          ['Supplier', `${item.supplier.code} - ${item.supplier.name}`], ['Supplier invoice', `${item.supplierInvoiceNumber} (${formatDate(item.supplierInvoiceDate)})`],
          ['Purchase order', item.poNumber], ['Goods receipt', `${item.grnNumber} (DC ${item.supplierDcNumber})`],
          ['Payment terms', `${item.paymentTermsDays} days`], ['Due date', formatDate(item.dueDate)], ['Accounting document', item.accountingNumber]
        ]} />
        <LinesTable lines={item.lines} totals={item.totals} taxType={item.taxType} />
      </section>

      {item.status === 'Issued' && (
        <section className="em-section">
          <h3>Post accounting document</h3>
          <p className="em-muted">Debits purchases ({formatMoney(item.totals.subtotal)}) and input GST, credits the supplier ({formatMoney(item.totals.grandTotal)}).</p>
          <div className="pu-grid">
            <label>Posting date<input type="date" value={postingDate} min={item.supplierInvoiceDate} max={todayIst()} onChange={(e) => setPostingDate(e.target.value)} /></label>
          </div>
          <div className="em-toolbar">
            <button type="button" className="em-primary-btn" disabled={busy} onClick={post}><BookOpen size={18} /> {busy ? 'Posting...' : 'Post accounting document'}</button>
          </div>
        </section>
      )}

      <div className="em-toolbar">
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/purchase/invoices')}><ArrowLeft size={18} /> Back to list</button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate(`/purchase/orders/${item.purchaseOrderId}`)}>Open purchase order</button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate(`/purchase/receipts/${item.receiptId}`)}>Open goods receipt</button>
        {item.accountingDocId && <button type="button" className="em-secondary-btn" onClick={() => navigate(`/purchase/accounting/${item.accountingDocId}`)}>Open {item.accountingNumber}</button>}
        {item.status === 'Issued' && <button type="button" className="bom-small-btn danger" onClick={() => setPopup(true)}>Cancel invoice</button>}
      </div>
      <History history={item.history} />
      <ReasonPopup isOpen={popup} title="Cancel purchase invoice" message="The invoice stays on record as cancelled and the goods receipt can be invoiced again." confirmText="Cancel invoice" onClose={() => setPopup(false)} onConfirm={cancel} busy={busy} />
    </BomShell>
  );
};

// --- accounting document -------------------------------------------------------------------------------------

export const AccountingDetail = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const { id, item, error, setError, reload } = useDocument('/accounting');
  const [popup, setPopup] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!item) return <BomShell isAdmin={isAdmin} title="Accounting document">{error ? <ErrorBox message={error} /> : <p className="em-muted">Loading...</p>}</BomShell>;

  const cancel = async (reason) => {
    setPopup(false);
    setBusy(true);
    try {
      await purchaseApi(`/accounting/${id}/cancel`, { method: 'POST', body: { reason } });
      await reload();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <BomShell isAdmin={isAdmin} title={`Accounting Document ${item.adNumber}`}>
      <div className="pu-head"><span className={`em-status ${statusTone(item.status)}`}>{item.status}</span></div>
      {item.cancelReason && <div className="bom-banner">Cancelled. Reason: {item.cancelReason}</div>}
      <ErrorBox message={error} />
      <section className="em-section">
        <Facts rows={[
          ['Posting date', formatDate(item.postingDate)], ['Supplier', `${item.supplier.code} - ${item.supplier.name}`],
          ['Invoice', `${item.invoiceNumber} (supplier ${item.supplierInvoiceNumber})`], ['Purchase order', item.poNumber], ['Goods receipt', item.grnNumber]
        ]} />
        <div className="em-table-wrap">
          <table className="em-table">
            <thead><tr><th>Account</th><th>Narration</th><th className="bom-right">Debit (₹)</th><th className="bom-right">Credit (₹)</th></tr></thead>
            <tbody>
              {item.entries.map((entry, index) => (
                <tr key={index}>
                  <td><strong>{entry.code}</strong> {entry.name}</td>
                  <td>{entry.narration}</td>
                  <td className="bom-right">{entry.side === 'Dr' ? formatMoney(entry.amount) : ''}</td>
                  <td className="bom-right">{entry.side === 'Cr' ? formatMoney(entry.amount) : ''}</td>
                </tr>
              ))}
              <tr className="pu-total-row"><td colSpan={2}><strong>Total</strong></td><td className="bom-right"><strong>{formatMoney(item.totals.debit)}</strong></td><td className="bom-right"><strong>{formatMoney(item.totals.credit)}</strong></td></tr>
            </tbody>
          </table>
        </div>
      </section>
      <div className="em-toolbar">
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/purchase/accounting')}><ArrowLeft size={18} /> Back to list</button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate(`/purchase/invoices/${item.invoiceId}`)}>Open invoice</button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate(`/purchase/orders/${item.purchaseOrderId}`)}>Open purchase order</button>
        {item.status === 'Posted' && <button type="button" className="bom-small-btn danger" onClick={() => setPopup(true)}>Cancel document</button>}
      </div>
      <History history={item.history} />
      <ReasonPopup isOpen={popup} title="Cancel accounting document" message="The entry is reversed: the invoice goes back to 'to account' and the order is no longer complete." confirmText="Cancel document" onClose={() => setPopup(false)} onConfirm={cancel} busy={busy} />
    </BomShell>
  );
};
