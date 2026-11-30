import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Trash2, Save, ArrowLeft } from 'lucide-react';
import PartySelect from '../../components/PartySelect';
import { BomShell, ErrorBox } from '../Bom/BomShell';
import { lendingApi, newKey, describeLendingError } from './lendingApi';
import '../../styles/pageStyles/Purchase/Purchase.css';

const todayIso = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const emptyLine = () => ({ key: crypto.randomUUID(), materialId: '', quantity: '' });

// Issue a returnable delivery note: borrower, raw materials from stock, quantities. Stock goes out when it is saved.
const LendingForm = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [partyType, setPartyType] = useState('customer');
  const [partyId, setPartyId] = useState('');
  const [issueDate, setIssueDate] = useState(todayIso());
  const [expectedReturnDate, setExpectedReturnDate] = useState('');
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([emptyLine()]);
  const [materials, setMaterials] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(newKey());
  const savingRef = useRef(false);

  useEffect(() => {
    lendingApi('/materials').then((data) => setMaterials(data.items)).catch((err) => setError(err.message));
  }, []);

  const byId = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);

  const problem = () => {
    if (!partyId) return `Select the ${partyType}`;
    const used = lines.filter((line) => line.materialId || line.quantity);
    if (used.length === 0) return 'Add at least one material';
    for (const [index, line] of used.entries()) {
      const material = byId.get(line.materialId);
      if (!material) return `Line ${index + 1}: select a material`;
      if (!(Number(line.quantity) > 0)) return `Line ${index + 1}: enter a quantity above 0`;
      if (Number(line.quantity) > material.inStock) return `Line ${index + 1}: only ${material.inStock} ${material.unit} of ${material.materialName} in stock`;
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
    try {
      const { item } = await lendingApi('', {
        method: 'POST', key: keyRef.current,
        body: {
          partyType, partyId, issueDate, expectedReturnDate, vehicleNumber, notes,
          lines: lines.filter((line) => line.materialId).map((line) => ({ materialId: line.materialId, quantity: Number(line.quantity) }))
        }
      });
      navigate(`/stock/lending/${item.id}`, { replace: true });
    } catch (err) {
      setError(describeLendingError(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <BomShell isAdmin={isAdmin} title="New Lending Delivery Note">
      <ErrorBox message={error} />
      <section className="em-section">
        <h3>Borrower</h3>
        <div className="em-tabs" role="tablist">
          {[['customer', 'Customer'], ['supplier', 'Supplier']].map(([value, label]) => (
            <button key={value} type="button" role="tab" aria-selected={partyType === value} className={`em-tab ${partyType === value ? 'active' : ''}`} onClick={() => { setPartyType(value); setPartyId(''); }}>{label}</button>
          ))}
        </div>
        <div className="pu-grid">
          <label className="pu-span">
            {partyType === 'customer' ? 'Customer' : 'Supplier'} *
            <PartySelect key={partyType} kind={partyType === 'customer' ? 'customers' : 'suppliers'} value={partyId} emptyLabel={`Choose a ${partyType}`} onChange={(party) => setPartyId(party.id)} />
          </label>
          <label>Date<input type="date" value={issueDate} max={todayIso()} onChange={(e) => setIssueDate(e.target.value)} /></label>
          <label>Expected return date<input type="date" value={expectedReturnDate} min={issueDate} onChange={(e) => setExpectedReturnDate(e.target.value)} /></label>
          <label>Vehicle number<input value={vehicleNumber} maxLength={20} onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())} /></label>
        </div>
      </section>

      <section className="em-section">
        <h3>Materials lent</h3>
        <div className="em-table-wrap">
          <table className="em-table pu-lines">
            <thead><tr><th>#</th><th>Raw material</th><th className="bom-right">In stock</th><th className="bom-right">Quantity</th><th></th></tr></thead>
            <tbody>
              {lines.map((line, index) => {
                const material = byId.get(line.materialId);
                const taken = new Set(lines.filter((other) => other.key !== line.key).map((other) => other.materialId));
                return (
                  <tr key={line.key}>
                    <td>{index + 1}</td>
                    <td>
                      <select value={line.materialId} onChange={(e) => setLines((current) => current.map((l) => (l.key === line.key ? { ...l, materialId: e.target.value } : l)))}>
                        <option value="">Select a material</option>
                        {materials.filter((m) => !taken.has(m.id) && m.inStock > 0).map((m) => (
                          <option key={m.id} value={m.id}>{m.materialCode} - {m.materialName} ({m.inStock} {m.unit} in stock)</option>
                        ))}
                      </select>
                    </td>
                    <td className="bom-right">{material ? `${material.inStock} ${material.unit}` : '-'}</td>
                    <td className="bom-right">
                      <input inputMode="decimal" value={line.quantity} onChange={(e) => /^\d*\.?\d{0,3}$/.test(e.target.value) && setLines((current) => current.map((l) => (l.key === line.key ? { ...l, quantity: e.target.value } : l)))} />
                    </td>
                    <td>
                      <button type="button" className="sp-icon-btn danger" title="Remove line" aria-label="Remove line" onClick={() => setLines((current) => (current.length === 1 ? [emptyLine()] : current.filter((l) => l.key !== line.key)))}><Trash2 size={16} /></button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="em-toolbar">
          <button type="button" className="em-secondary-btn" onClick={() => setLines((current) => [...current, emptyLine()])}><Plus size={16} /> Add material</button>
        </div>
        <label className="pu-block">Notes<textarea className="pu-notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      </section>

      <div className="em-toolbar">
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/stock/lending')}><ArrowLeft size={18} /> Back to list</button>
        <button type="button" className="em-primary-btn" disabled={saving} onClick={save}><Save size={18} /> {saving ? 'Saving...' : 'Issue delivery note'}</button>
      </div>
      <p className="bom-muted-small">Saving takes the quantities out of stock. They go back into stock when the borrower returns them.</p>
    </BomShell>
  );
};

export default LendingForm;
