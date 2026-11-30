import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Pencil, Trash2, ArrowLeft, Star } from 'lucide-react';
import Popup from '../../components/popup';
import PartySelect from '../../components/PartySelect';
import SearchSelect from '../../components/SearchSelect';
import { BomShell, ErrorBox } from './BomShell';
import { supplierPriceApi, fetchMasterMaterials } from './bomApi';

const todayIso = () => new Date().toISOString().slice(0, 10);
const emptyForm = () => ({ id: '', supplierId: '', materialCode: '', materialLabel: '', supplierMaterialNo: '', price: '', validFrom: todayIso(), validTo: '', preferred: false });
const STATUS_LABEL = { current: 'Current', upcoming: 'Upcoming', expired: 'Expired' };
const STATUS_TONE = { current: 'green', upcoming: 'amber', expired: 'grey' };
const money = (value) => Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

// Which supplier sells which raw material, at what price, for which dates. One preferred supplier per material.
const SupplierPrices = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [masters, setMasters] = useState([]);
  const [filterSupplier, setFilterSupplier] = useState('');
  const [filterMaterial, setFilterMaterial] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [errorList, setErrorList] = useState([]);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [toDeactivate, setToDeactivate] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const savingRef = useRef(false);

  const rawMasters = useMemo(() => masters.filter((item) => item.materialFlow === 'BOM'), [masters]);

  useEffect(() => {
    fetchMasterMaterials().then(setMasters).catch((err) => setError(`Could not load the material list: ${err.message}`));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const query = new URLSearchParams();
    if (filterSupplier) query.set('supplierId', filterSupplier);
    if (filterMaterial) query.set('materialCode', filterMaterial);
    supplierPriceApi(`?${query.toString()}`)
      .then((data) => !cancelled && setItems(Array.isArray(data.items) ? data.items : []))
      .catch((err) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [filterSupplier, filterMaterial, reloadTick]);

  const nameOf = useCallback((code) => masters.find((item) => item.materialCode === code)?.materialName || '', [masters]);
  const labelFor = (item) => `${item.materialCode} - ${item.materialName || ''}`;

  const openNew = () => { setErrorList([]); setForm(emptyForm()); };
  const openEdit = (record) => {
    setErrorList([]);
    setForm({
      id: record.id, supplierId: record.supplierId, materialCode: record.materialCode, materialLabel: `${record.materialCode} - ${nameOf(record.materialCode)}`,
      supplierMaterialNo: record.supplierMaterialNo || '', price: String(record.price), validFrom: record.validFrom, validTo: record.validTo || '', preferred: Boolean(record.preferred)
    });
  };

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    setErrorList([]);
    const body = {
      supplierId: form.supplierId, materialCode: form.materialCode, supplierMaterialNo: form.supplierMaterialNo,
      price: form.price, validFrom: form.validFrom, validTo: form.validTo, preferred: form.preferred
    };
    try {
      if (form.id) await supplierPriceApi(`/${encodeURIComponent(form.id)}`, { method: 'PUT', body });
      else await supplierPriceApi('', { method: 'POST', body });
      setForm(null);
      setReloadTick((tick) => tick + 1);
    } catch (err) {
      setErrorList(err.errors?.length ? err.errors : [err.message]);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const confirmDeactivate = async () => {
    const record = toDeactivate;
    setToDeactivate(null);
    try {
      await supplierPriceApi(`/${encodeURIComponent(record.id)}/deactivate`, { method: 'POST' });
      setReloadTick((tick) => tick + 1);
    } catch (err) {
      setError(err.message);
    }
  };

  const setField = (patch) => setForm((current) => ({ ...current, ...patch }));

  return (
    <BomShell isAdmin={isAdmin} title="Supplier Prices">
      <div className="em-toolbar">
        <button type="button" className="em-primary-btn" onClick={openNew}><Plus size={18} /> Add supplier price</button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom')}><ArrowLeft size={18} /> Back to BOM</button>
      </div>

      <div className="sp-filters">
        <label>
          Supplier
          <PartySelect kind="suppliers" value={filterSupplier} emptyLabel="All suppliers" onChange={(party) => setFilterSupplier(party.id)} />
        </label>
        <label>
          Raw material
          <select value={filterMaterial} onChange={(e) => setFilterMaterial(e.target.value)}>
            <option value="">All raw materials</option>
            {rawMasters.map((item) => <option key={item.materialCode} value={item.materialCode}>{item.materialCode} - {item.materialName}</option>)}
          </select>
        </label>
      </div>

      <ErrorBox message={error} />

      {loading ? (
        <p className="em-muted">Loading...</p>
      ) : items.length === 0 ? (
        <p className="em-muted">No supplier prices yet. Click "Add supplier price" to link a supplier to a raw material.</p>
      ) : (
        <div className="em-table-wrap">
          <table className="em-table sp-table">
            <thead>
              <tr>
                <th>Raw material</th><th>Supplier</th><th>Supplier part no.</th>
                <th className="bom-right">Price</th><th>Valid from</th><th>Valid to</th><th>Status</th><th></th>
              </tr>
            </thead>
            <tbody>
              {items.map((record) => (
                <tr key={record.id}>
                  <td><strong>{record.materialCode}</strong> <span className="bom-muted-small">{nameOf(record.materialCode)}</span></td>
                  <td>
                    {record.supplierNo} - {record.supplierName}
                    {record.preferred && <span className="sp-preferred" title="Preferred supplier"><Star size={13} /> Preferred</span>}
                  </td>
                  <td>{record.supplierMaterialNo || '-'}</td>
                  <td className="bom-right bom-nowrap">{money(record.price)}</td>
                  <td className="bom-nowrap">{record.validFrom}</td>
                  <td className="bom-nowrap">{record.validTo || 'Open'}</td>
                  <td>
                    <span className={`bom-status-pill ${STATUS_TONE[record.status]}`}>{STATUS_LABEL[record.status]}</span>
                    {record.status === 'current' && record.daysLeft !== null && record.daysLeft <= 30 && <span className="bom-muted-small"> ends in {record.daysLeft}d</span>}
                  </td>
                  <td className="sp-actions-cell">
                    <button type="button" className="sp-icon-btn" title="Edit" aria-label="Edit price" onClick={() => openEdit(record)}><Pencil size={16} /></button>
                    <button type="button" className="sp-icon-btn danger" title="Deactivate" aria-label="Deactivate price" onClick={() => setToDeactivate(record)}><Trash2 size={16} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {form && (
        <div className="sp-overlay" role="dialog" aria-modal="true" onMouseDown={(e) => e.target === e.currentTarget && !saving && setForm(null)}>
          <div className="sp-dialog">
            <h3>{form.id ? 'Edit supplier price' : 'Add supplier price'}</h3>
            <ErrorBox errors={errorList} />
            <div className="sp-grid">
              <label className="sp-span">
                Supplier *
                <PartySelect kind="suppliers" value={form.supplierId} emptyLabel="Choose a supplier" onChange={(party) => setField({ supplierId: party.id })} />
              </label>
              <label className="sp-span">
                Raw material *
                {form.id ? (
                  <input value={form.materialLabel} disabled />
                ) : (
                  <SearchSelect
                    options={rawMasters}
                    selectedLabel={form.materialLabel}
                    placeholder="Search raw material by code, name or cat no"
                    matches={(option, query) => [option.materialCode, option.materialName, option.catNo].some((value) => String(value || '').toLowerCase().includes(query))}
                    onSelect={(option) => setField({ materialCode: option.materialCode, materialLabel: labelFor(option) })}
                    getKey={(option) => option.id || option.materialCode}
                    renderOption={(option) => (
                      <span className="so-material-option"><span>{option.materialCode} - {option.materialName}</span>{option.catNo && <small>Cat {option.catNo}</small>}</span>
                    )}
                    emptyText="No matching raw material"
                  />
                )}
              </label>
              <label>
                Price per unit *
                <input inputMode="decimal" value={form.price} placeholder="0.00" onChange={(e) => /^\d*\.?\d{0,4}$/.test(e.target.value) && setField({ price: e.target.value })} />
              </label>
              <label>
                Supplier part number
                <input value={form.supplierMaterialNo} maxLength={60} placeholder="optional" onChange={(e) => setField({ supplierMaterialNo: e.target.value })} />
              </label>
              <label>
                Valid from *
                <input type="date" value={form.validFrom} onChange={(e) => setField({ validFrom: e.target.value })} />
              </label>
              <label>
                Valid to (blank = open)
                <input type="date" value={form.validTo} onChange={(e) => setField({ validTo: e.target.value })} />
              </label>
              <label className="sp-span sp-check">
                <input type="checkbox" checked={form.preferred} onChange={(e) => setField({ preferred: e.target.checked })} />
                Preferred supplier for this raw material (used for costs and shortage lists)
              </label>
            </div>
            <div className="sp-actions">
              <button type="button" className="em-secondary-btn" disabled={saving} onClick={() => setForm(null)}>Cancel</button>
              <button type="button" className="em-primary-btn" disabled={saving || !form.supplierId || !form.materialCode || form.price === '' || !form.validFrom} onClick={save}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      <Popup
        isOpen={Boolean(toDeactivate)}
        onClose={() => setToDeactivate(null)}
        onConfirm={confirmDeactivate}
        title="Deactivate price"
        message={`Deactivate the price of ${toDeactivate?.materialCode || ''} from ${toDeactivate?.supplierName || ''}? The record is kept for history but no longer used.`}
        type="warning"
        confirmText="Deactivate"
        cancelText="Keep"
      />
    </BomShell>
  );
};

export default SupplierPrices;
