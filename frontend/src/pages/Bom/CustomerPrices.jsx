import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Pencil, Trash2, ArrowLeft } from 'lucide-react';
import Popup from '../../components/popup';
import PartySelect from '../../components/PartySelect';
import SearchSelect from '../../components/SearchSelect';
import { BomShell, ErrorBox } from './BomShell';
import { customerPriceApi, apiCall, fetchMasterMaterials } from './bomApi';

const todayIso = () => new Date().toISOString().slice(0, 10);
const emptyForm = () => ({ id: '', customerId: '', materialCode: '', materialLabel: '', customerMaterialNo: '', price: '', discountPct: '', validFrom: todayIso(), validTo: '' });
const STATUS_LABEL = { current: 'Current', upcoming: 'Upcoming', expired: 'Expired' };
const STATUS_TONE = { current: 'green', upcoming: 'amber', expired: 'grey' };
const money = (value) => Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const numberInput = (text, decimals) => new RegExp(`^\\d*\\.?\\d{0,${decimals}}$`).test(text);

// What each customer pays for each Final Material, plus the customer's own part number. Dates never overlap.
const CustomerPrices = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [masters, setMasters] = useState([]);
  const [filterCustomer, setFilterCustomer] = useState('');
  const [filterMaterial, setFilterMaterial] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [errorList, setErrorList] = useState([]);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [toDeactivate, setToDeactivate] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [costs, setCosts] = useState(new Map());
  const savingRef = useRef(false);

  const finalMasters = useMemo(() => masters.filter((item) => item.materialFlow === 'FIN'), [masters]);
  const nameOf = (code) => masters.find((item) => item.materialCode === code)?.materialName || '';

  useEffect(() => {
    fetchMasterMaterials().then(setMasters).catch((err) => setError(`Could not load the material list: ${err.message}`));
  }, []);

  // Material cost of each Final Material (sum of its raw materials x quantity x today's supplier price), worked out by the server
  useEffect(() => {
    apiCall('/relationships')
      .then((data) => setCosts(new Map((data.customerMaterials || []).map((r) => [r.materialCode, r]))))
      .catch(() => {});
  }, [reloadTick]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const query = new URLSearchParams();
    if (filterCustomer) query.set('customerId', filterCustomer);
    if (filterMaterial) query.set('materialCode', filterMaterial);
    customerPriceApi(`?${query.toString()}`)
      .then((data) => !cancelled && setItems(Array.isArray(data.items) ? data.items : []))
      .catch((err) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [filterCustomer, filterMaterial, reloadTick]);

  const setField = (patch) => setForm((current) => ({ ...current, ...patch }));
  const openNew = () => { setErrorList([]); setForm(emptyForm()); };
  const openEdit = (record) => {
    setErrorList([]);
    setForm({
      id: record.id, customerId: record.customerId, materialCode: record.materialCode, materialLabel: `${record.materialCode} - ${nameOf(record.materialCode)}`,
      customerMaterialNo: record.customerMaterialNo || '', price: String(record.price), discountPct: record.discountPct ? String(record.discountPct) : '',
      validFrom: record.validFrom, validTo: record.validTo || ''
    });
  };

  const finalPreview = form && form.price !== '' ? Math.round(Number(form.price) * (1 - Number(form.discountPct || 0) / 100) * 10000) / 10000 : null;

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setErrorList([]);
    const body = {
      customerId: form.customerId, materialCode: form.materialCode, customerMaterialNo: form.customerMaterialNo,
      price: form.price, discountPct: form.discountPct, validFrom: form.validFrom, validTo: form.validTo
    };
    try {
      if (form.id) await customerPriceApi(`/${encodeURIComponent(form.id)}`, { method: 'PUT', body });
      else await customerPriceApi('', { method: 'POST', body });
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
      await customerPriceApi(`/${encodeURIComponent(record.id)}/deactivate`, { method: 'POST' });
      setReloadTick((tick) => tick + 1);
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <BomShell isAdmin={isAdmin} title="Customer Prices">
      <div className="em-toolbar">
        <button type="button" className="em-primary-btn" onClick={openNew}><Plus size={18} /> Add customer price</button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom')}><ArrowLeft size={18} /> Back to BOM</button>
      </div>

      <div className="sp-filters">
        <label>
          Customer
          <PartySelect kind="customers" value={filterCustomer} emptyLabel="All customers" onChange={(party) => setFilterCustomer(party.id)} />
        </label>
        <label>
          Final Material
          <select value={filterMaterial} onChange={(e) => setFilterMaterial(e.target.value)}>
            <option value="">All Final Materials</option>
            {finalMasters.map((item) => <option key={item.materialCode} value={item.materialCode}>{item.materialCode} - {item.materialName}</option>)}
          </select>
        </label>
      </div>

      <ErrorBox message={error} />

      {loading ? (
        <p className="em-muted">Loading...</p>
      ) : items.length === 0 ? (
        <p className="em-muted">No customer prices yet. Click "Add customer price" to set what a customer pays for a Final Material.</p>
      ) : (
        <div className="em-table-wrap">
          <table className="em-table sp-table">
            <thead>
              <tr>
                <th>Final Material</th><th>Customer</th><th>Customer part no.</th>
                <th className="bom-right">Price</th><th className="bom-right">Discount</th><th className="bom-right">Final price</th><th className="bom-right">Material cost</th><th>Margin</th>
                <th>Valid from</th><th>Valid to</th><th>Status</th><th></th>
              </tr>
            </thead>
            <tbody>
              {items.map((record) => (
                <tr key={record.id}>
                  <td><strong>{record.materialCode}</strong> <span className="bom-muted-small">{nameOf(record.materialCode)}</span></td>
                  <td>{record.customerNo} - {record.customerName}</td>
                  <td>{record.customerMaterialNo || '-'}</td>
                  <td className="bom-right bom-nowrap">{money(record.price)}</td>
                  <td className="bom-right">{record.discountPct ? `${record.discountPct}%` : '-'}</td>
                  <td className="bom-right bom-nowrap"><strong>{money(record.finalPrice)}</strong></td>
                  {(() => {
                    const info = costs.get(record.materialCode);
                    const cost = info && info.materialCost !== null ? info : null;
                    const margin = record.status === 'current' && cost && cost.costComplete ? record.finalPrice - cost.materialCost : null;
                    return (
                      <>
                        <td className="bom-right bom-nowrap">{cost ? `${money(cost.materialCost)}${cost.costComplete ? '' : '*'}` : <span className="bom-muted-small">no BOM cost</span>}</td>
                        <td className="bom-nowrap">{margin === null ? <span className="bom-muted-small">-</span> : <span className={`bom-status-pill ${margin < 0 ? 'red' : 'green'}`}>{money(margin)} ({Math.round((margin / record.finalPrice) * 10000) / 100}%)</span>}</td>
                      </>
                    );
                  })()}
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
            <h3>{form.id ? 'Edit customer price' : 'Add customer price'}</h3>
            <ErrorBox errors={errorList} />
            <div className="sp-grid">
              <label className="sp-span">
                Customer *
                <PartySelect kind="customers" value={form.customerId} emptyLabel="Choose a customer" onChange={(party) => setField({ customerId: party.id })} />
              </label>
              <label className="sp-span">
                Final Material *
                {form.id ? (
                  <input value={form.materialLabel} disabled />
                ) : (
                  <SearchSelect
                    options={finalMasters}
                    selectedLabel={form.materialLabel}
                    placeholder="Search Final Material by code, name or cat no"
                    matches={(option, query) => [option.materialCode, option.materialName, option.catNo].some((value) => String(value || '').toLowerCase().includes(query))}
                    onSelect={(option) => setField({ materialCode: option.materialCode, materialLabel: `${option.materialCode} - ${option.materialName || ''}` })}
                    getKey={(option) => option.id || option.materialCode}
                    renderOption={(option) => (
                      <span className="so-material-option"><span>{option.materialCode} - {option.materialName}</span>{option.catNo && <small>Cat {option.catNo}</small>}</span>
                    )}
                    emptyText="No matching Final Material"
                  />
                )}
              </label>
              <label>
                Price per unit *
                <input inputMode="decimal" value={form.price} placeholder="0.00" onChange={(e) => numberInput(e.target.value, 4) && setField({ price: e.target.value })} />
              </label>
              <label>
                Discount % (optional)
                <input inputMode="decimal" value={form.discountPct} placeholder="0" onChange={(e) => numberInput(e.target.value, 2) && setField({ discountPct: e.target.value })} />
              </label>
              <label>
                Customer part number
                <input value={form.customerMaterialNo} maxLength={60} placeholder="optional" onChange={(e) => setField({ customerMaterialNo: e.target.value })} />
              </label>
              <label>
                Final price
                <input value={finalPreview === null ? '' : money(finalPreview)} disabled />
              </label>
              <label>
                Valid from *
                <input type="date" value={form.validFrom} onChange={(e) => setField({ validFrom: e.target.value })} />
              </label>
              <label>
                Valid to (blank = open)
                <input type="date" value={form.validTo} onChange={(e) => setField({ validTo: e.target.value })} />
              </label>
            </div>
            <div className="sp-actions">
              <button type="button" className="em-secondary-btn" disabled={saving} onClick={() => setForm(null)}>Cancel</button>
              <button type="button" className="em-primary-btn" disabled={saving || !form.customerId || !form.materialCode || form.price === '' || !form.validFrom} onClick={save}>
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
        message={`Deactivate the price of ${toDeactivate?.materialCode || ''} for ${toDeactivate?.customerName || ''}? The record is kept for history but no longer used.`}
        type="warning"
        confirmText="Deactivate"
        cancelText="Keep"
      />
    </BomShell>
  );
};

export default CustomerPrices;
