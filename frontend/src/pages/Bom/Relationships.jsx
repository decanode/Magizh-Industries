import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Search, Star } from 'lucide-react';
import { BomShell, ErrorBox } from './BomShell';
import { apiCall } from './bomApi';

const TABS = [
  { value: 'supplier', label: 'By supplier' },
  { value: 'customer', label: 'By customer' },
  { value: 'material', label: 'By material' }
];
const STATUS_LABEL = { current: 'Current', upcoming: 'Upcoming', expired: 'Expired' };
const STATUS_TONE = { current: 'green', upcoming: 'amber', expired: 'grey' };
const money = (value) => Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const StatusChip = ({ record }) => (
  <>
    <span className={`bom-status-pill ${STATUS_TONE[record.status]}`}>{STATUS_LABEL[record.status]}</span>
    {record.status === 'current' && record.daysLeft !== null && record.daysLeft <= 30 && <span className="bom-muted-small"> ends in {record.daysLeft}d</span>}
  </>
);

const Margin = ({ record }) => {
  if (record.marginAmount === null || record.marginAmount === undefined) {
    return <span className="bom-muted-small">{record.status !== 'current' ? 'price not current' : record.materialCost === null ? 'no BOM cost' : 'raw price missing'}</span>;
  }
  const tone = record.marginAmount < 0 ? 'red' : 'green';
  return <span className={`bom-status-pill ${tone}`}>{money(record.marginAmount)} ({record.marginPct}%)</span>;
};

const groupBy = (list, keyOf, labelOf) => {
  const groups = new Map();
  list.forEach((record) => {
    const key = keyOf(record);
    if (!groups.has(key)) groups.set(key, { key, label: labelOf(record), rows: [] });
    groups.get(key).rows.push(record);
  });
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
};

// Read-only views over supplier prices and customer prices, with the material cost and margin of Final Materials.
const Relationships = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [tab, setTab] = useState('supplier');
  const [data, setData] = useState({ supplierMaterials: [], customerMaterials: [] });
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    apiCall('/relationships')
      .then((result) => setData({ supplierMaterials: result.supplierMaterials || [], customerMaterials: result.customerMaterials || [] }))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const term = search.trim().toLowerCase();
  const matches = (record, ...fields) => !term || fields.some((field) => String(record[field] || '').toLowerCase().includes(term));
  const suppliers = useMemo(() => data.supplierMaterials.filter((r) => matches(r, 'supplierName', 'supplierNo', 'materialCode', 'materialName')), [data, term]); // eslint-disable-line react-hooks/exhaustive-deps
  const customers = useMemo(() => data.customerMaterials.filter((r) => matches(r, 'customerName', 'customerNo', 'materialCode', 'materialName')), [data, term]); // eslint-disable-line react-hooks/exhaustive-deps

  const bySupplier = useMemo(() => groupBy(suppliers, (r) => r.supplierId, (r) => `${r.supplierNo} - ${r.supplierName}`), [suppliers]);
  const byCustomer = useMemo(() => groupBy(customers, (r) => r.customerId, (r) => `${r.customerNo} - ${r.customerName}`), [customers]);
  const rawByMaterial = useMemo(() => groupBy(suppliers, (r) => r.materialCode, (r) => `${r.materialCode} ${r.materialName}`), [suppliers]);
  const finByMaterial = useMemo(() => groupBy(customers, (r) => r.materialCode, (r) => `${r.materialCode} ${r.materialName}`), [customers]);

  const empty = <p className="em-muted">Nothing to show yet. Add prices under Supplier Prices and Customer Prices.</p>;

  return (
    <BomShell isAdmin={isAdmin} title="Relationships">
      <div className="em-toolbar">
        <div className="em-search">
          <Search size={18} />
          <input type="text" placeholder="Search supplier, customer or material..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="em-tabs" role="tablist">
          {TABS.map((item) => (
            <button key={item.value} type="button" role="tab" aria-selected={tab === item.value} className={`em-tab ${tab === item.value ? 'active' : ''}`} onClick={() => setTab(item.value)}>
              {item.label}
            </button>
          ))}
        </div>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom')}><ArrowLeft size={18} /> Back to BOM</button>
      </div>

      <ErrorBox message={error} />
      {loading && <p className="em-muted">Loading...</p>}

      {!loading && tab === 'supplier' && (bySupplier.length === 0 ? empty : bySupplier.map((group) => (
        <section key={group.key} className="em-section">
          <h3>{group.label}</h3>
          <div className="em-table-wrap">
            <table className="em-table">
              <thead><tr><th>Raw material</th><th>Supplier part no.</th><th className="bom-right">Price</th><th>Valid</th><th>Status</th></tr></thead>
              <tbody>
                {group.rows.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.materialCode}</strong> <span className="bom-muted-small">{r.materialName}</span>{r.preferred && <span className="sp-preferred"><Star size={13} /> Preferred</span>}</td>
                    <td>{r.supplierMaterialNo || '-'}</td>
                    <td className="bom-right bom-nowrap">{money(r.price)} / {r.unit}</td>
                    <td className="bom-nowrap">{r.validFrom} to {r.validTo || 'open'}</td>
                    <td><StatusChip record={r} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )))}

      {!loading && tab === 'customer' && (byCustomer.length === 0 ? empty : byCustomer.map((group) => (
        <section key={group.key} className="em-section">
          <h3>{group.label}</h3>
          <div className="em-table-wrap">
            <table className="em-table">
              <thead><tr><th>Final Material</th><th>Customer part no.</th><th className="bom-right">Final price</th><th className="bom-right">Material cost</th><th>Margin</th><th>Valid</th><th>Status</th></tr></thead>
              <tbody>
                {group.rows.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.materialCode}</strong> <span className="bom-muted-small">{r.materialName}</span></td>
                    <td>{r.customerMaterialNo || '-'}</td>
                    <td className="bom-right bom-nowrap">{money(r.finalPrice)}</td>
                    <td className="bom-right bom-nowrap">{r.materialCost === null ? '-' : `${money(r.materialCost)}${r.costComplete ? '' : '*'}`}</td>
                    <td><Margin record={r} /></td>
                    <td className="bom-nowrap">{r.validFrom} to {r.validTo || 'open'}</td>
                    <td><StatusChip record={r} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )))}

      {!loading && tab === 'material' && (rawByMaterial.length === 0 && finByMaterial.length === 0 ? empty : (
        <>
          {rawByMaterial.length > 0 && (
            <section className="em-section">
              <h3>Raw materials and their suppliers</h3>
              <div className="em-table-wrap">
                <table className="em-table">
                  <thead><tr><th>Raw material</th><th>Supplier</th><th className="bom-right">Price</th><th>Valid</th><th>Status</th></tr></thead>
                  <tbody>
                    {rawByMaterial.flatMap((group) => group.rows.map((r, index) => (
                      <tr key={r.id}>
                        <td>{index === 0 ? <><strong>{r.materialCode}</strong> <span className="bom-muted-small">{r.materialName}</span></> : ''}</td>
                        <td>{r.supplierNo} - {r.supplierName}{r.preferred && <span className="sp-preferred"><Star size={13} /> Preferred</span>}</td>
                        <td className="bom-right bom-nowrap">{money(r.price)} / {r.unit}</td>
                        <td className="bom-nowrap">{r.validFrom} to {r.validTo || 'open'}</td>
                        <td><StatusChip record={r} /></td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {finByMaterial.length > 0 && (
            <section className="em-section">
              <h3>Final Materials and their customers</h3>
              <div className="em-table-wrap">
                <table className="em-table">
                  <thead><tr><th>Final Material</th><th>Customer</th><th className="bom-right">Final price</th><th className="bom-right">Material cost</th><th>Margin</th><th>Status</th></tr></thead>
                  <tbody>
                    {finByMaterial.flatMap((group) => group.rows.map((r, index) => (
                      <tr key={r.id}>
                        <td>{index === 0 ? <><strong>{r.materialCode}</strong> <span className="bom-muted-small">{r.materialName}</span></> : ''}</td>
                        <td>{r.customerNo} - {r.customerName}</td>
                        <td className="bom-right bom-nowrap">{money(r.finalPrice)}</td>
                        <td className="bom-right bom-nowrap">{r.materialCost === null ? '-' : `${money(r.materialCost)}${r.costComplete ? '' : '*'}`}</td>
                        <td><Margin record={r} /></td>
                        <td><StatusChip record={r} /></td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
              <p className="bom-muted-small">* material cost is incomplete: at least one raw material in the BOM has no current supplier price.</p>
            </section>
          )}
        </>
      ))}
    </BomShell>
  );
};

export default Relationships;
