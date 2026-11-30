import { useState, useEffect, useRef, useMemo, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, Plus, Trash2, Calculator } from 'lucide-react';
import { BomShell, ErrorBox } from '../Bom/BomShell';
import { bomApi, fmt } from '../Bom/bomApi';

const money = (value) => Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const UNITS_PATTERN = /^\d{0,7}$/;
const isValidUnits = (text) => /^[1-9]\d*$/.test(String(text));

const ecStatus = (ec) => {
  if (ec.toMake <= 0) return { tone: 'green', label: 'In stock' };
  if (ec.inStock > 0) return { tone: 'amber', label: 'Partly in stock' };
  return { tone: 'red', label: 'Make all' };
};

const newPlanRow = () => ({ key: crypto.randomUUID(), sycdCode: '', units: '' });

// Shows what a number of Customer Material units needs: Final Materials, what is in stock, what to make and the raw materials for it.
const BomTracker = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [tab, setTab] = useState('one');
  const [products, setProducts] = useState([]);
  const [productsError, setProductsError] = useState('');
  const [productsLoading, setProductsLoading] = useState(true);

  // One Customer Material
  const [sycdCode, setSycdCode] = useState('');
  const [units, setUnits] = useState('1');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState({});
  const [onlyShort, setOnlyShort] = useState(false);
  const requestId = useRef(0);

  // All Customer Materials
  const [plans, setPlans] = useState([newPlanRow()]);
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState('');
  const [summaryOnlyShort, setSummaryOnlyShort] = useState(false);
  const summaryBusy = useRef(false);

  useEffect(() => {
    let cancelled = false;
    bomApi('/products?status=active')
      .then((data) => !cancelled && setProducts(Array.isArray(data.items) ? data.items : []))
      .catch((err) => !cancelled && setProductsError(err.message))
      .finally(() => !cancelled && setProductsLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const unitsOk = isValidUnits(units);

  // Recalculate when the Customer Material or amount changes, a moment after typing stops. Older answers are ignored.
  useEffect(() => {
    if (!sycdCode || !unitsOk) {
      requestId.current += 1;
      setResult(null);
      setLoading(false);
      return undefined;
    }
    const timer = setTimeout(() => runTracker(), 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sycdCode, units]);

  const runTracker = async () => {
    if (!sycdCode || !isValidUnits(units)) return;
    const id = ++requestId.current;
    setLoading(true);
    setError('');
    try {
      const data = await bomApi(`/tracker/${encodeURIComponent(sycdCode)}?units=${Number(units)}`);
      if (id !== requestId.current) return;
      setResult(data);
      setExpanded({});
    } catch (err) {
      if (id !== requestId.current) return;
      setResult(null);
      setError(err.message);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  };

  const shortByCode = useMemo(() => {
    const map = new Map();
    (result?.rawTotals || []).forEach((raw) => map.set(raw.materialCode, Number(raw.shortage) > 0));
    return map;
  }, [result]);

  // Overall stock of each raw material (shared by every Final Material), shown on the raw rows under each Final Material
  const stockByCode = useMemo(() => {
    const map = new Map();
    (result?.rawTotals || []).forEach((raw) => map.set(raw.materialCode, raw.inStock));
    return map;
  }, [result]);

  const rawRows = useMemo(() => {
    const rows = result?.rawTotals || [];
    return onlyShort ? rows.filter((row) => Number(row.shortage) > 0) : rows;
  }, [result, onlyShort]);

  const toggleAll = (open) => {
    const next = {};
    (result?.ecs || []).forEach((ec) => {
      next[`${ec.ecCode}|${ec.variantId}`] = open;
    });
    setExpanded(next);
  };

  // All Customer Materials tab
  const updatePlan = (key, changes) => {
    setSummary(null);
    setPlans((current) => current.map((row) => (row.key === key ? { ...row, ...changes } : row)));
  };

  const planProblem = useMemo(() => {
    const filled = plans.filter((row) => row.sycdCode || row.units);
    if (filled.length === 0) return 'Add at least one Customer Material with the units needed.';
    const seen = new Set();
    for (const row of filled) {
      if (!row.sycdCode) return 'Choose a Customer Material on every row (or remove the empty row).';
      if (!isValidUnits(row.units)) return `Enter whole units (1 or more) for ${row.sycdCode}.`;
      if (seen.has(row.sycdCode)) return `${row.sycdCode} is listed twice. Combine the units into one row.`;
      seen.add(row.sycdCode);
    }
    return '';
  }, [plans]);

  const runSummary = async () => {
    if (summaryBusy.current || planProblem) return;
    summaryBusy.current = true;
    setSummaryLoading(true);
    setSummaryError('');
    try {
      const body = { plans: plans.filter((row) => row.sycdCode).map((row) => ({ sycdCode: row.sycdCode, units: Number(row.units) })) };
      const data = await bomApi('/tracker/summary', { method: 'POST', body });
      setSummary(Array.isArray(data.rawTotals) ? data.rawTotals : []);
    } catch (err) {
      setSummary(null);
      setSummaryError(err.message);
    } finally {
      summaryBusy.current = false;
      setSummaryLoading(false);
    }
  };

  // Short raw materials grouped by the supplier we buy them from (groundwork for purchase orders)
  const bySupplier = useMemo(() => {
    const groups = new Map();
    (summary || []).filter((row) => Number(row.shortage) > 0).forEach((row) => {
      const key = row.supplierId || row.supplierName || 'none';
      const group = groups.get(key) || { key, label: row.supplierName ? `${row.supplierNo ? row.supplierNo + ' - ' : ''}${row.supplierName}` : 'No supplier set', materials: [], cost: 0, unpriced: 0 };
      group.materials.push(row.materialCode);
      if (row.shortageCost === null || row.shortageCost === undefined) group.unpriced += 1;
      else group.cost += row.shortageCost;
      groups.set(key, group);
    });
    return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [summary]);
  const summaryRows = useMemo(() => (summary || []).filter((row) => !summaryOnlyShort || Number(row.shortage) > 0), [summary, summaryOnlyShort]);

  const productSelect = (value, onChange, disabled = false) => (
    <select value={value} disabled={disabled || productsLoading} onChange={(e) => onChange(e.target.value)}>
      <option value="">{productsLoading ? 'Loading...' : products.length ? 'Select a Customer Material' : 'No active Customer Materials'}</option>
      {products.map((item) => (
        <option key={item.sycdCode} value={item.sycdCode}>{item.sycdCode}{item.name ? ` - ${item.name}` : ''}</option>
      ))}
    </select>
  );

  const summaryCards = result?.summary || {};
  const canBuild = Number(result?.canBuildUnits ?? 0);
  const wanted = Number(result?.units ?? units);

  return (
    <BomShell isAdmin={isAdmin} title="BOM Tracker">
      <div className="em-toolbar">
        <div className="em-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'one'} className={`em-tab ${tab === 'one' ? 'active' : ''}`} onClick={() => setTab('one')}>One Customer Material</button>
          <button type="button" role="tab" aria-selected={tab === 'all'} className={`em-tab ${tab === 'all' ? 'active' : ''}`} onClick={() => setTab('all')}>All Customer Materials</button>
        </div>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom')}>Back to Customer Material list</button>
      </div>

      <ErrorBox message={productsError ? `Could not load the Customer Material list: ${productsError}` : ''} />

      {tab === 'one' && (
        <>
          <section className="em-section">
            <div className="bom-tracker-controls">
              <label>
                Customer Material
                {productSelect(sycdCode, setSycdCode)}
              </label>
              <label>
                Units of Customer Material needed
                <input
                  className="bom-units"
                  inputMode="numeric"
                  value={units}
                  placeholder="e.g. 100"
                  onChange={(e) => UNITS_PATTERN.test(e.target.value) && setUnits(e.target.value)}
                />
              </label>
              <button type="button" className="em-primary-btn" disabled={!sycdCode || !unitsOk || loading} onClick={runTracker}>
                <Calculator size={16} /> {loading ? 'Calculating...' : 'Calculate'}
              </button>
            </div>
            {units !== '' && !unitsOk && <p className="bom-field-error">Enter a whole number of 1 or more.</p>}
            {units === '' && <p className="bom-field-error">Enter how many units of the Customer Material you need.</p>}
          </section>

          <ErrorBox message={error} />

          {!sycdCode ? (
            <p className="em-muted">Choose a Customer Material and the number of units to see what is needed.</p>
          ) : loading && !result ? (
            <p className="em-muted">Calculating...</p>
          ) : result ? (
            <div style={{ opacity: loading ? 0.6 : 1, display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              <div className="bom-stat-row">
                <div className="bom-stat"><span className="bom-stat-value">{fmt(summaryCards.ecRequired)}</span><span className="bom-stat-label">Final Material required</span></div>
                <div className="bom-stat green"><span className="bom-stat-value">{fmt(summaryCards.ecInStock)}</span><span className="bom-stat-label">Final Material in stock</span></div>
                <div className={`bom-stat ${Number(summaryCards.ecToMake) > 0 ? 'amber' : 'green'}`}><span className="bom-stat-value">{fmt(summaryCards.ecToMake)}</span><span className="bom-stat-label">Final Material to make</span></div>
                <div className={`bom-stat ${Number(summaryCards.rawShortLines) > 0 ? 'red' : 'green'}`}><span className="bom-stat-value">{fmt(summaryCards.rawShortLines)}</span><span className="bom-stat-label">Raw material lines short</span></div>
                <div className={`bom-stat ${canBuild >= wanted ? 'green' : canBuild > 0 ? 'amber' : 'red'}`}>
                  <span className="bom-stat-value">{fmt(canBuild)}</span>
                  <span className="bom-stat-label">Can build {fmt(canBuild)} of {fmt(wanted)} units now</span>
                </div>
                {result.costs && (
                  <div className={`bom-stat ${result.costs.unpricedShortages > 0 ? 'amber' : 'green'}`}>
                    <span className="bom-stat-value">{money(result.costs.shortageCost)}</span>
                    <span className="bom-stat-label">Est. cost of short materials{result.costs.unpricedShortages > 0 ? ` (${result.costs.unpricedShortages} without a price)` : ''}</span>
                  </div>
                )}
              </div>

              <section className="em-section">
                <div className="bom-section-head">
                  <h3>Final Materials and their raw materials</h3>
                  <div className="bom-actions-cell">
                    <button type="button" className="bom-small-btn" onClick={() => toggleAll(true)}>Expand all</button>
                    <button type="button" className="bom-small-btn" onClick={() => toggleAll(false)}>Collapse all</button>
                  </div>
                </div>
                {(result.ecs || []).length === 0 ? (
                  <p className="em-muted">This Customer Material has no Final Material lines.</p>
                ) : (
                  <div className="em-table-wrap">
                    <table className="em-table">
                      <thead>
                        <tr>
                          <th></th>
                          <th>Final Material / raw material</th>
                          <th>BOM</th>
                          <th className="bom-right">Qty per Customer Material</th>
                          <th className="bom-right">Required</th>
                          <th className="bom-right">In stock</th>
                          <th className="bom-right">To make</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.ecs.map((ec) => {
                          const key = `${ec.ecCode}|${ec.variantId}`;
                          const open = Boolean(expanded[key]);
                          const status = ecStatus(ec);
                          return (
                            <Fragment key={key}>
                              <tr className="em-clickable bom-ec-row" onClick={() => setExpanded((current) => ({ ...current, [key]: !open }))}>
                                <td>
                                  <button type="button" className="bom-expand-btn" aria-label={open ? 'Collapse' : 'Expand'} aria-expanded={open}>
                                    {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                                  </button>
                                </td>
                                <td>
                                  <strong>{ec.ecCode}</strong> {ec.ecName && <span className="bom-muted-small">{ec.ecName}</span>}
                                  {Number(ec.unitCost) > 0 && (
                                    <div className="bom-muted-small">Material cost {money(ec.unitCost)} per unit{ec.costComplete ? '' : ' (some raw materials have no price)'}</div>
                                  )}
                                </td>
                                <td>{ec.variantLabel || ec.variantId}</td>
                                <td className="bom-right">{fmt(ec.qtyPerUnit)}</td>
                                <td className="bom-right">{fmt(ec.required)}</td>
                                <td className="bom-right">{fmt(ec.inStock)}</td>
                                <td className="bom-right"><strong>{fmt(ec.toMake)}</strong></td>
                                <td><span className={`bom-status-pill ${status.tone}`}>{status.label}</span></td>
                              </tr>
                              {open && (ec.raws || []).length === 0 && (
                                <tr className="bom-raw-row"><td></td><td colSpan={7} className="bom-muted-small">No raw materials listed.</td></tr>
                              )}
                              {open && (ec.raws || []).map((raw) => (
                                <tr key={`${key}|${raw.materialCode}`} className={`bom-raw-row ${shortByCode.get(raw.materialCode) ? 'bom-short-row' : ''}`}>
                                  <td></td>
                                  <td className="bom-raw-name"><span className="bom-raw-branch">&#x2514;</span>{raw.materialCode} <span className="bom-muted-small">{raw.materialName}</span></td>
                                  <td></td>
                                  <td className="bom-right bom-muted-small">{fmt(raw.qtyPerEc)} {raw.unit} per Final Material</td>
                                  <td className="bom-right">{Number(ec.toMake) > 0 ? `${fmt(raw.required)} ${raw.unit}` : '-'}</td>
                                  <td className="bom-right">{fmt(stockByCode.get(raw.materialCode) ?? 0)} {raw.unit}</td>
                                  <td></td>
                                  <td>
                                    {Number(ec.toMake) <= 0 ? (
                                      <span className="bom-status-pill grey">Not needed</span>
                                    ) : shortByCode.get(raw.materialCode) ? (
                                      <span className="bom-status-pill red">Short</span>
                                    ) : (
                                      <span className="bom-status-pill green">Enough</span>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="em-section">
                <div className="bom-section-head">
                  <h3>Raw materials needed</h3>
                  <label className="bom-toggle">
                    <input type="checkbox" checked={onlyShort} onChange={(e) => setOnlyShort(e.target.checked)} /> Show only shortages
                  </label>
                </div>
                {rawRows.length === 0 ? (
                  <p className="em-muted">{onlyShort ? 'No raw material is short. Everything needed is in stock.' : 'No raw materials are needed.'}</p>
                ) : (
                  <div className="em-table-wrap">
                    <table className="em-table">
                      <thead>
                        <tr><th>Material</th><th>Supplier</th><th>Unit</th><th className="bom-right">Price</th><th className="bom-right">Required</th><th className="bom-right">In stock</th><th className="bom-right">Shortage</th></tr>
                      </thead>
                      <tbody>
                        {rawRows.map((raw) => {
                          const short = Number(raw.shortage) > 0;
                          return (
                            <tr key={raw.materialCode} className={short ? 'bom-short-row' : ''}>
                              <td><strong>{raw.materialCode}</strong> <span className="bom-muted-small">{raw.materialName}</span></td>
                              <td>{raw.supplierName ? `${raw.supplierNo ? raw.supplierNo + ' - ' : ''}${raw.supplierName}` : '-'}</td>
                              <td>{raw.unit}</td>
                              <td className="bom-right">{raw.unitPrice === null || raw.unitPrice === undefined ? <span className="bom-muted-small">no price</span> : money(raw.unitPrice)}</td>
                              <td className="bom-right">{fmt(raw.required)}</td>
                              <td className="bom-right">{fmt(raw.inStock)}</td>
                              <td className={`bom-right ${short ? 'bom-short' : ''}`}>{short ? fmt(raw.shortage) : '-'}{short && raw.shortageCost !== null && raw.shortageCost !== undefined && <div className="bom-muted-small">cost {money(raw.shortageCost)}</div>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          ) : null}
        </>
      )}

      {tab === 'all' && (
        <>
          <section className="em-section">
            <h3>Plan several Customer Materials together</h3>
            <p className="em-muted">Add each Customer Material with its units. Raw materials are added up across all of them and stock is counted once.</p>
            <div className="em-table-wrap">
              <table className="em-table">
                <thead><tr><th>Customer Material</th><th style={{ width: 160 }}>Units</th><th></th></tr></thead>
                <tbody>
                  {plans.map((row) => (
                    <tr key={row.key}>
                      <td>{productSelect(row.sycdCode, (value) => updatePlan(row.key, { sycdCode: value }), summaryLoading)}</td>
                      <td>
                        <input
                          inputMode="numeric"
                          value={row.units}
                          placeholder="units"
                          disabled={summaryLoading}
                          onChange={(e) => UNITS_PATTERN.test(e.target.value) && updatePlan(row.key, { units: e.target.value })}
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="em-icon-btn"
                          title="Remove row"
                          disabled={summaryLoading}
                          onClick={() => {
                            setSummary(null);
                            setPlans((current) => (current.length === 1 ? [newPlanRow()] : current.filter((item) => item.key !== row.key)));
                          }}
                        >
                          <Trash2 size={16} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="bom-sub-actions">
              <button type="button" className="em-secondary-btn" disabled={summaryLoading} onClick={() => setPlans((current) => [...current, newPlanRow()])}>
                <Plus size={16} /> Add Customer Material
              </button>
              <button type="button" className="em-primary-btn" disabled={summaryLoading || Boolean(planProblem)} onClick={runSummary}>
                <Calculator size={16} /> {summaryLoading ? 'Calculating...' : 'Calculate'}
              </button>
            </div>
            {planProblem && plans.some((row) => row.sycdCode || row.units) && <p className="bom-field-error">{planProblem}</p>}
          </section>

          <ErrorBox message={summaryError} />

          {summary && (
            <section className="em-section">
              <div className="bom-section-head">
                <h3>Raw materials needed (all Customer Materials)</h3>
                <label className="bom-toggle">
                  <input type="checkbox" checked={summaryOnlyShort} onChange={(e) => setSummaryOnlyShort(e.target.checked)} /> Show only shortages
                </label>
              </div>
              {summaryRows.length === 0 ? (
                <p className="em-muted">{summaryOnlyShort ? 'No raw material is short.' : 'No raw materials are needed.'}</p>
              ) : (
                <div className="em-table-wrap">
                  <table className="em-table">
                    <thead>
                      <tr><th>Material</th><th>Supplier</th><th>Unit</th><th className="bom-right">Price</th><th className="bom-right">Required</th><th className="bom-right">In stock</th><th className="bom-right">Shortage</th><th>Used in</th></tr>
                    </thead>
                    <tbody>
                      {summaryRows.map((raw) => {
                        const short = Number(raw.shortage) > 0;
                        return (
                          <tr key={raw.materialCode} className={short ? 'bom-short-row' : ''}>
                            <td><strong>{raw.materialCode}</strong> <span className="bom-muted-small">{raw.materialName}</span></td>
                            <td>{raw.supplierName ? `${raw.supplierNo ? raw.supplierNo + ' - ' : ''}${raw.supplierName}` : '-'}</td>
                            <td>{raw.unit}</td>
                              <td className="bom-right">{raw.unitPrice === null || raw.unitPrice === undefined ? <span className="bom-muted-small">no price</span> : money(raw.unitPrice)}</td>
                            <td className="bom-right">{fmt(raw.required)}</td>
                            <td className="bom-right">{fmt(raw.inStock)}</td>
                            <td className={`bom-right ${short ? 'bom-short' : ''}`}>{short ? fmt(raw.shortage) : '-'}{short && raw.shortageCost !== null && raw.shortageCost !== undefined && <div className="bom-muted-small">cost {money(raw.shortageCost)}</div>}</td>
                            <td><div className="bom-tags">{(raw.usedIn || []).map((code) => <span key={code} className="bom-tag">{code}</span>)}</div></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {bySupplier.length > 0 && (
                <>
                  <h3 style={{ marginTop: '1.5rem' }}>To buy, grouped by supplier</h3>
                  <div className="em-table-wrap">
                    <table className="em-table">
                      <thead>
                        <tr><th>Supplier</th><th>Materials short</th><th className="bom-right">Est. cost</th></tr>
                      </thead>
                      <tbody>
                        {bySupplier.map((group) => (
                          <tr key={group.key}>
                            <td>{group.label}</td>
                            <td>{group.materials.join(', ')}</td>
                            <td className="bom-right">{group.unpriced > 0 ? `${money(group.cost)} + ${group.unpriced} without price` : money(group.cost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          )}
        </>
      )}
    </BomShell>
  );
};

export default BomTracker;
