import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Eye, Printer, Undo2 } from 'lucide-react';
import { BomShell, ErrorBox } from '../Bom/BomShell';
import { ReasonPopup, History } from '../Purchase/PurchaseParts';
import { lendingApi, formatDate, openPdf, describeLendingError, noteState } from './lendingApi';
import '../../styles/pageStyles/Purchase/Purchase.css';

const todayIso = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const round3 = (value) => Math.round(value * 1000) / 1000;
const outstandingOf = (line) => round3(line.quantity - (line.returnedQty || 0) - (line.settledQty || 0));

// One lending delivery note: what is still out, the returns so far, and the actions: record a return, settle, cancel.
const LendingDetail = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const { id } = useParams();
  const [note, setNote] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(null); // { date, note, quantities }
  const [popup, setPopup] = useState(null); // 'settle' | 'cancel'

  const load = () => lendingApi(`/${id}`).then(({ item }) => { setNote(item); setError(''); }).catch((err) => setError(err.message));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!note) return <BomShell isAdmin={isAdmin} title="Lending delivery note">{error ? <ErrorBox message={error} /> : <p className="em-muted">Loading...</p>}</BomShell>;

  const open = ['Issued', 'Partly returned'].includes(note.status);
  const state = noteState(note);
  const startReturn = () => setReturning({
    date: todayIso(), note: '',
    quantities: Object.fromEntries(note.lines.map((line) => [line.lineNo, String(outstandingOf(line))]))
  });

  const saveReturn = async () => {
    const lines = note.lines.map((line) => ({ lineNo: line.lineNo, quantity: Number(returning.quantities[line.lineNo]) || 0 })).filter((line) => line.quantity > 0);
    if (lines.length === 0) { setError('Enter the quantity returned for at least one material'); return; }
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { item } = await lendingApi(`/${id}/return`, { method: 'POST', body: { returnDate: returning.date, note: returning.note, lines, version: note.version } });
      setNote(item);
      setReturning(null);
      setMessage(item.status === 'Closed' ? 'Everything is back. The note is closed.' : 'Return recorded and added to stock.');
    } catch (err) {
      setError(describeLendingError(err));
    } finally {
      setBusy(false);
    }
  };

  const act = async (path, reason) => {
    setPopup(null);
    setBusy(true);
    setError('');
    try {
      const { item } = await lendingApi(`/${id}/${path}`, { method: 'POST', body: { reason } });
      setNote(item);
      setMessage(path === 'settle' ? 'Balance settled. The note is closed.' : 'Delivery note cancelled and the stock given back.');
    } catch (err) {
      setError(describeLendingError(err));
    } finally {
      setBusy(false);
    }
  };

  const showPdf = (print) => openPdf(`/lending/${id}/pdf`, { print }).catch((err) => setError(err.message));
  const anyBack = note.lines.some((line) => (line.returnedQty || 0) > 0 || (line.settledQty || 0) > 0);

  return (
    <BomShell isAdmin={isAdmin} title={`Delivery Note ${note.lnNumber}`}>
      <div className="pu-head"><span className={`em-status ${state.tone}`}>{state.label}</span><span className="bom-muted-small">Returnable</span></div>
      {note.cancelReason && <div className="bom-banner">Cancelled. Reason: {note.cancelReason}</div>}
      {note.settleReason && <div className="bom-banner ok">Balance settled without return. Reason: {note.settleReason}</div>}
      <ErrorBox message={error} />
      {message && <div className="bom-banner ok">{message}</div>}

      <section className="em-section">
        <div className="pu-facts">
          <div><span>Borrower</span><strong>{note.party.code} - {note.party.name}</strong></div>
          <div><span>Date</span><strong>{formatDate(note.issueDate)}</strong></div>
          <div><span>Expected return</span><strong>{note.expectedReturnDate ? formatDate(note.expectedReturnDate) : '-'}</strong></div>
          {note.vehicleNumber && <div><span>Vehicle</span><strong>{note.vehicleNumber}</strong></div>}
          <div><span>Operator</span><strong>{note.operator}</strong></div>
          {note.notes && <div><span>Notes</span><strong>{note.notes}</strong></div>}
        </div>
        <div className="em-table-wrap">
          <table className="em-table">
            <thead><tr><th>#</th><th>Material</th><th className="bom-right">Lent</th><th className="bom-right">Returned</th><th className="bom-right">Settled</th><th className="bom-right">Still out</th></tr></thead>
            <tbody>
              {note.lines.map((line) => (
                <tr key={line.lineNo}>
                  <td>{line.lineNo}</td>
                  <td><strong>{line.materialCode}</strong> <span className="bom-muted-small">{line.materialName}</span></td>
                  <td className="bom-right">{line.quantity} {line.unit}</td>
                  <td className="bom-right">{line.returnedQty || 0}</td>
                  <td className="bom-right">{line.settledQty || 0}</td>
                  <td className="bom-right"><strong>{outstandingOf(line)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {returning && (
        <section className="em-section">
          <h3>Record a return</h3>
          <p className="em-muted">The returned quantities are added back to stock.</p>
          <div className="pu-grid">
            <label>Returned on<input type="date" value={returning.date} min={note.issueDate} max={todayIso()} onChange={(e) => setReturning({ ...returning, date: e.target.value })} /></label>
            <label>Note (optional)<input value={returning.note} maxLength={200} onChange={(e) => setReturning({ ...returning, note: e.target.value })} /></label>
          </div>
          <div className="em-table-wrap">
            <table className="em-table">
              <thead><tr><th>Material</th><th className="bom-right">Still out</th><th className="bom-right">Returned now</th></tr></thead>
              <tbody>
                {note.lines.map((line) => (
                  <tr key={line.lineNo}>
                    <td>{line.materialCode} <span className="bom-muted-small">{line.materialName}</span></td>
                    <td className="bom-right">{outstandingOf(line)}</td>
                    <td className="bom-right">
                      <input className="pu-qty" inputMode="decimal" disabled={outstandingOf(line) <= 0} value={returning.quantities[line.lineNo] ?? ''}
                        onChange={(e) => /^\d*\.?\d{0,3}$/.test(e.target.value) && setReturning({ ...returning, quantities: { ...returning.quantities, [line.lineNo]: e.target.value } })} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="em-toolbar">
            <button type="button" className="em-primary-btn" disabled={busy} onClick={saveReturn}>{busy ? 'Saving...' : 'Add to stock'}</button>
            <button type="button" className="em-secondary-btn" disabled={busy} onClick={() => setReturning(null)}>Cancel</button>
          </div>
        </section>
      )}

      {(note.returns || []).length > 0 && (
        <section className="em-section">
          <h3>Returns so far</h3>
          <div className="em-table-wrap">
            <table className="em-table">
              <thead><tr><th>Date</th><th>Materials</th><th>Recorded by</th><th>Note</th></tr></thead>
              <tbody>
                {note.returns.map((entry) => (
                  <tr key={entry.id}>
                    <td>{formatDate(entry.date)}</td>
                    <td>{entry.lines.map((l) => { const line = note.lines.find((x) => x.lineNo === l.lineNo); return `${line?.materialName || l.lineNo}: ${l.quantity}`; }).join(', ')}</td>
                    <td>{entry.by}</td>
                    <td>{entry.note || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <div className="em-toolbar">
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/stock/lending')}><ArrowLeft size={18} /> Back to list</button>
        <button type="button" className="em-secondary-btn" onClick={() => showPdf(false)}><Eye size={18} /> View PDF</button>
        <button type="button" className="em-secondary-btn" onClick={() => showPdf(true)}><Printer size={18} /> Print</button>
        {open && !returning && <button type="button" className="em-primary-btn" onClick={startReturn}><Undo2 size={18} /> Record return</button>}
        {open && <button type="button" className="em-secondary-btn" onClick={() => setPopup('settle')}>Settle balance</button>}
        {note.status === 'Issued' && !anyBack && <button type="button" className="bom-small-btn danger" onClick={() => setPopup('cancel')}>Cancel note</button>}
      </div>
      <History history={note.history} />

      <ReasonPopup isOpen={popup === 'settle'} title="Settle the balance" message="Use this when the borrower will not return the rest (paid for, replaced or used up). Stock does not change and the note closes." confirmText="Settle balance" busy={busy} onClose={() => setPopup(null)} onConfirm={(reason) => act('settle', reason)} />
      <ReasonPopup isOpen={popup === 'cancel'} title="Cancel delivery note" message="Nothing has come back yet. The lent quantities go back into stock and the note stays on record as cancelled." confirmText="Cancel note" busy={busy} onClose={() => setPopup(null)} onConfirm={(reason) => act('cancel', reason)} />
    </BomShell>
  );
};

export default LendingDetail;
