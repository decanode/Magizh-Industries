import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import PartySelect from '../../components/PartySelect';
import { useNavigate, useParams, useSearchParams, useLocation } from 'react-router-dom';
import { Save, Plus, Trash2, ArrowLeft, RefreshCw } from 'lucide-react';
import SearchSelect from '../../components/SearchSelect';
import { BomShell, ErrorBox } from './BomShell';
import { bomApi, fetchMasterMaterials, fmt, formatDateTime, usedByCodes, isQtyInput } from './bomApi';

const CODE_PATTERN = /^[A-Z0-9][A-Z0-9._-]{1,29}$/;
const DRAFT_MAX_AGE_MS = 2 * 60 * 60 * 1000;

const emptyLine = () => ({ key: crypto.randomUUID(), ecCode: '', ecName: '', variantId: '', variantLabel: '', qty: '', rawCount: null });

const fromServerLines = (lines = []) =>
  lines.map((line) => ({
    key: crypto.randomUUID(),
    ecCode: line.ecCode,
    ecName: line.ecName || '',
    variantId: line.variantId || '',
    variantLabel: line.variantLabel || '',
    qty: String(line.qtyPerUnit ?? ''),
    rawCount: line.rawCount ?? null
  }));

const readDraft = (key) => {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) || 'null');
    return draft && Date.now() - draft.savedAt < DRAFT_MAX_AGE_MS ? draft : null;
  } catch {
    return null;
  }
};
const clearDraft = (key) => {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* storage unavailable - nothing to clear */
  }
};

// Create or change one Customer Material: its name, and which Final Material (and which variant of it) it needs, and how many.
const BomEditor = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { sycdCode: codeParam } = useParams();
  const isNew = !codeParam;
  const draftKey = `bom-draft:${isNew ? 'new' : codeParam}`;
  const returnPath = isNew ? '/bom/products/new' : `/bom/products/${encodeURIComponent(codeParam)}`;

  const [product, setProduct] = useState(null);
  const [sycdCode, setSycdCode] = useState('');
  const [name, setName] = useState('');
  const [customer, setCustomer] = useState('Schneider');
  const [customerId, setCustomerId] = useState('');
  const [lines, setLines] = useState([emptyLine()]);
  const [masters, setMasters] = useState([]);
  const [variantsByEc, setVariantsByEc] = useState({});
  const [revisions, setRevisions] = useState([]);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [errorList, setErrorList] = useState([]);
  const [stale, setStale] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState(location.state?.notice || '');
  const [reloadTick, setReloadTick] = useState(0);
  const savingRef = useRef(false);

  const archived = product?.status === 'archived';

  const ecMasters = useMemo(() => masters.filter((item) => item.materialFlow === 'FIN'), [masters]);
  const masterByCode = useMemo(() => new Map(masters.map((item) => [item.materialCode, item])), [masters]);

  useEffect(() => {
    let cancelled = false;
    fetchMasterMaterials()
      .then((list) => !cancelled && setMasters(list))
      .catch((err) => !cancelled && setError(`Could not load the Final Material list: ${err.message}`));
    return () => {
      cancelled = true;
    };
  }, []);

  const loadVariants = useCallback(async (ecCode) => {
    if (!ecCode) return [];
    try {
      const data = await bomApi(`/variants?ecCode=${encodeURIComponent(ecCode)}&status=active`);
      const list = Array.isArray(data.items) ? data.items : [];
      setVariantsByEc((current) => ({ ...current, [ecCode]: list }));
      return list;
    } catch (err) {
      setVariantsByEc((current) => ({ ...current, [ecCode]: [] }));
      setError(`Could not load BOMs for Final Material ${ecCode}: ${err.message}`);
      return [];
    }
  }, []);

  // Load the product (or prepare a new one), restore unsaved edits when coming back from a variant screen, and
  // apply a variant that was just created or chosen over there.
  useEffect(() => {
    let cancelled = false;
    const restore = searchParams.get('restore') === '1';
    const pickVariant = searchParams.get('pickVariant');
    const draft = restore ? readDraft(draftKey) : null;
    clearDraft(draftKey);

    const run = async () => {
      setLoading(true);
      try {
        let item = null;
        if (!isNew) {
          const data = await bomApi(`/products/${encodeURIComponent(codeParam)}`);
          item = data.item;
          if (!item) throw new Error('Customer Material not found');
        }
        if (cancelled) return;

        let nextLines = item ? fromServerLines(item.lines) : [emptyLine()];
        let nextName = item ? item.name || '' : '';
        let nextCustomer = item ? item.customer || 'Schneider' : 'Schneider';
        let nextCode = item ? item.sycdCode : '';
        let isDirty = false;
        let message = '';

        // Unsaved edits are only restored if nobody saved a newer revision in the meantime
        if (draft && (isNew || draft.revision === item?.revision)) {
          nextLines = draft.lines;
          nextName = draft.name;
          nextCustomer = draft.customer;
          nextCode = isNew ? draft.sycdCode : nextCode;
          isDirty = true;
          message = 'Your unsaved changes were restored.';
        } else if (draft) {
          message = 'This Customer Material was changed by someone else while you were away, so your unsaved edits could not be restored.';
        }

        if (pickVariant) {
          try {
            const data = await bomApi(`/variants/${encodeURIComponent(pickVariant)}`);
            const picked = data.item;
            if (picked) {
              const target = nextLines.find((line) => line.ecCode === picked.ecCode) || nextLines.find((line) => !line.ecCode && !line.qty);
              if (target) {
                nextLines = nextLines.map((line) =>
                  line === target ? { ...line, ecCode: picked.ecCode, ecName: line.ecName || picked.ecName || '', variantId: picked.variantId, variantLabel: picked.label || '' } : line
                );
              } else {
                nextLines = [...nextLines, { ...emptyLine(), ecCode: picked.ecCode, ecName: picked.ecName || '', variantId: picked.variantId, variantLabel: picked.label || '' }];
              }
              isDirty = true;
              message = `BOM ${picked.label || picked.variantId} was added to the BOM. Remember to save.`;
            }
          } catch (err) {
            message = `Could not apply the chosen BOM: ${err.message}`;
          }
        }
        if (cancelled) return;

        setProduct(item);
        setSycdCode(nextCode);
        setName(nextName);
        setCustomer(nextCustomer);
        setCustomerId(item?.customerId || '');
        setLines(nextLines.length ? nextLines : [emptyLine()]);
        setDirty(isDirty);
        setStale(false);
        setError('');
        setErrorList([]);
        if (message) setNotice(message);

        [...new Set(nextLines.map((line) => line.ecCode).filter(Boolean))].forEach((code) => loadVariants(code));
        if (item) {
          bomApi(`/products/${encodeURIComponent(item.sycdCode)}/revisions`)
            .then((data) => !cancelled && setRevisions(Array.isArray(data.items) ? data.items : []))
            .catch(() => !cancelled && setRevisions([]));
        }
        // Drop the one-shot parameters so a refresh does not re-apply them
        if (restore || pickVariant) navigate(returnPath, { replace: true });
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    run();
    return () => {
      cancelled = true;
    };
    // searchParams is read once per load on purpose
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeParam, reloadTick]);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const touch = () => {
    setDirty(true);
    setNotice('');
  };

  const updateLine = (key, changes) => {
    touch();
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...changes } : line)));
  };

  const removeLine = (key) => {
    touch();
    setLines((current) => (current.length === 1 ? [emptyLine()] : current.filter((line) => line.key !== key)));
  };

  const chooseEc = async (key, master) => {
    const code = master.materialCode;
    updateLine(key, { ecCode: code, ecName: master.materialName || '', variantId: '', variantLabel: '', rawCount: null });
    const list = await loadVariants(code);
    // Always start with the most recent BOM (highest version number); the user can still pick another
    if (list.length > 0) {
      const versionOf = (item) => Number(String(item.variantId).match(/-V(d+)$/)?.[1]) || 0;
      const latest = list.reduce((best, item) => (versionOf(item) > versionOf(best) ? item : best), list[0]);
      setLines((current) =>
        current.map((line) => (line.key === key && line.ecCode === code && !line.variantId ? { ...line, variantId: latest.variantId, variantLabel: latest.label || '', rawCount: latest.lineCount ?? null } : line))
      );
    }
  };

  const chooseVariant = (key, ecCode, variantId) => {
    const found = (variantsByEc[ecCode] || []).find((item) => item.variantId === variantId);
    updateLine(key, { variantId, variantLabel: found?.label || '', rawCount: found?.lineCount ?? null });
  };

  const goToVariant = (path) => {
    try {
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({ savedAt: Date.now(), revision: product?.revision, sycdCode, name, customer, lines })
      );
    } catch {
      /* storage unavailable - the screen still works, edits just are not kept */
    }
    const separator = path.includes('?') ? '&' : '?';
    navigate(`${path}${separator}returnTo=${encodeURIComponent(returnPath)}`);
  };

  const validation = useMemo(() => {
    const result = { general: [], fields: {}, byLine: {} };
    const code = sycdCode.trim().toUpperCase();
    if (isNew && !CODE_PATTERN.test(code)) {
      result.fields.sycdCode = 'Use 2 to 30 letters, digits, dot, dash or underscore, starting with a letter or digit (for example SYCD839).';
    }
    if (!name.trim()) result.fields.name = 'Enter a name for this Customer Material.';

    const used = lines.filter((line) => line.ecCode || line.qty || line.variantId);
    if (used.length === 0) result.general.push('Add at least one Final Material line.');

    const seen = new Map();
    used.forEach((line) => {
      if (line.ecCode) seen.set(line.ecCode, (seen.get(line.ecCode) || 0) + 1);
    });
    used.forEach((line) => {
      const problems = [];
      if (!line.ecCode) problems.push('Choose a Final Material.');
      else if (seen.get(line.ecCode) > 1) problems.push('This Final Material is already on another line. Each Final Material can appear once.');
      const qty = Number(line.qty);
      if (!line.qty || !Number.isFinite(qty) || qty <= 0) problems.push('Quantity per Customer Material must be greater than 0.');
      if (line.ecCode && !line.variantId) problems.push('Choose a variant, or create a new one.');
      if (problems.length) result.byLine[line.key] = problems;
    });
    result.ok = Object.keys(result.fields).length === 0 && result.general.length === 0 && Object.keys(result.byLine).length === 0;
    return result;
  }, [sycdCode, name, lines, isNew]);

  const reload = () => setReloadTick((tick) => tick + 1);

  const handleSave = async () => {
    if (savingRef.current || archived) return;
    setShowErrors(true);
    setError('');
    setErrorList([]);
    setNotice('');
    if (!validation.ok) {
      setError('Please fix the highlighted problems, then save again.');
      return;
    }

    const payloadLines = lines
      .filter((line) => line.ecCode || line.qty || line.variantId)
      .map((line) => ({ ecCode: line.ecCode, variantId: line.variantId, qtyPerUnit: Number(line.qty) }));

    savingRef.current = true;
    setSaving(true);
    try {
      if (isNew) {
        const code = sycdCode.trim().toUpperCase();
        await bomApi('/products', { method: 'POST', body: { sycdCode: code, name: name.trim(), customer: customer.trim() || 'Schneider', customerId, lines: payloadLines } });
        setDirty(false);
        navigate(`/bom/products/${encodeURIComponent(code)}`, { replace: true, state: { notice: `${code} was created.` } });
      } else {
        const data = await bomApi(`/products/${encodeURIComponent(codeParam)}`, {
          method: 'PUT',
          body: { name: name.trim(), customer: customer.trim() || 'Schneider', customerId, lines: payloadLines, expectedRevision: product.revision }
        });
        setDirty(false);
        setNotice(`Saved. This is now revision ${data.item?.revision ?? (product.revision || 0) + 1}.`);
        setShowErrors(false);
        const saved = new Set(payloadLines.map((line) => line.ecCode));
        saved.forEach((code) => loadVariants(code));
        // Reload so the lines show the server's names and counts
        const fresh = await bomApi(`/products/${encodeURIComponent(codeParam)}`);
        setProduct(fresh.item);
        setLines(fromServerLines(fresh.item.lines));
        setName(fresh.item.name || '');
        setCustomer(fresh.item.customer || 'Schneider');
        setCustomerId(fresh.item.customerId || '');
        bomApi(`/products/${encodeURIComponent(codeParam)}/revisions`).then((r) => setRevisions(Array.isArray(r.items) ? r.items : [])).catch(() => {});
      }
    } catch (err) {
      if (err.code === 'STALE_REVISION') {
        setStale(true);
        setError('Someone else changed this Customer Material while you were editing. Reload to see their changes, then redo your edits. Nothing was saved.');
      } else {
        setError(err.message);
        setErrorList(err.errors || []);
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const ecLabel = (line) => {
    if (!line.ecCode) return '';
    const name = line.ecName || masterByCode.get(line.ecCode)?.materialName || '';
    return name ? `${line.ecCode} - ${name}` : line.ecCode;
  };

  const optionsFor = (line) => {
    const list = variantsByEc[line.ecCode];
    if (!list) return null;
    // A variant that is no longer active stays visible so the line is not silently changed
    if (line.variantId && !list.some((item) => item.variantId === line.variantId)) {
      return [...list, { variantId: line.variantId, label: `${line.variantLabel || line.variantId} (not active)`, usedBy: [] }];
    }
    return list;
  };

  const title = isNew ? 'New Customer Material' : `Customer Material ${codeParam}`;

  return (
    <BomShell isAdmin={isAdmin} title={title}>
      <ErrorBox message={error} errors={errorList}>
        {stale && (
          <div style={{ marginTop: '0.5rem' }}>
            <button type="button" className="em-secondary-btn" onClick={reload}>
              <RefreshCw size={16} /> Reload latest version
            </button>
          </div>
        )}
      </ErrorBox>
      {notice && <div className="bom-banner ok">{notice}</div>}
      {archived && <div className="bom-banner">This Customer Material is archived and cannot be changed.</div>}

      {loading ? (
        <p className="em-muted">Loading...</p>
      ) : (
        <form
          className="em-form bom-wide"
          onSubmit={(event) => {
            event.preventDefault();
            handleSave();
          }}
        >
          <fieldset className="em-fieldset" disabled={saving || archived}>
            <section className="em-section">
              <h3>Customer Material</h3>
              <div className="em-grid">
                <label>
                  Customer Material No. *
                  <input
                    className={`em-code-input ${showErrors && validation.fields.sycdCode ? 'bom-input-bad' : ''}`}
                    value={sycdCode}
                    maxLength={30}
                    disabled={!isNew}
                    placeholder="e.g. SYCD839"
                    onChange={(e) => {
                      touch();
                      setSycdCode(e.target.value.toUpperCase());
                    }}
                  />
                  {!isNew && <span className="bom-muted-small">The code cannot be changed once created.</span>}
                  {showErrors && validation.fields.sycdCode && <span className="bom-field-error">{validation.fields.sycdCode}</span>}
                </label>
                <label>
                  Name *
                  <input
                    className={showErrors && validation.fields.name ? 'bom-input-bad' : ''}
                    value={name}
                    maxLength={120}
                    onChange={(e) => {
                      touch();
                      setName(e.target.value);
                    }}
                  />
                  {showErrors && validation.fields.name && <span className="bom-field-error">{validation.fields.name}</span>}
                </label>
                <label>
                  Customer (from Customer Master)
                  <PartySelect
                    kind="customers"
                    value={customerId}
                    currentLabel={customer}
                    emptyLabel={`Not linked - ${customer}`}
                    onChange={(party) => {
                      touch();
                      setCustomerId(party.id);
                      if (party.id) setCustomer(party.name);
                    }}
                  />
                </label>
              </div>
              {!isNew && product && (
                <p className="bom-muted-small" style={{ marginTop: '0.75rem' }}>
                  Revision {product.revision} · Last updated {formatDateTime(product.updatedAt)}
                </p>
              )}
            </section>

            <section className="em-section">
              <div className="em-section-head">
                <div>
                  <h3>Final Materials needed per Customer Material</h3>
                  <p className="em-muted">Pick the Final Material, how many of it one Customer Material needs, and which BOM (raw-material list) it uses.</p>
                </div>
              </div>
              {showErrors && validation.general.length > 0 && <p className="bom-field-error">{validation.general.join(' ')}</p>}

              <div className="em-table-wrap">
                <table className="em-table bom-lines-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th className="bom-col-wide">Final Material</th>
                      <th className="bom-col-qty">Qty per Customer Material</th>
                      <th className="bom-col-wide">BOM</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, index) => {
                      const problems = showErrors ? validation.byLine[line.key] : null;
                      const options = optionsFor(line);
                      return (
                        <tr key={line.key} className={problems ? 'bom-row-error' : ''}>
                          <td>{index + 1}</td>
                          <td className="bom-col-wide">
                            <SearchSelect
                              options={ecMasters}
                              selectedLabel={ecLabel(line)}
                              placeholder="Search Final Material by code, name or cat no"
                              matches={(option, query) => [option.materialCode, option.materialName, option.catNo].some((value) => String(value || '').toLowerCase().includes(query))}
                              onSelect={(option) => chooseEc(line.key, option)}
                              getKey={(option) => option.id || option.materialCode}
                              renderOption={(option) => (
                                <span className="so-material-option">
                                  <span>{option.materialCode} - {option.materialName}</span>
                                  {option.catNo && <small>Cat {option.catNo}</small>}
                                </span>
                              )}
                              emptyText={ecMasters.length ? 'No matching Final Material' : 'No Final Materials loaded'}
                            />
                          </td>
                          <td className="bom-col-qty">
                            <input
                              className="bom-qty"
                              inputMode="decimal"
                              value={line.qty}
                              placeholder="0"
                              onChange={(e) => isQtyInput(e.target.value) && updateLine(line.key, { qty: e.target.value })}
                            />
                          </td>
                          <td className="bom-col-wide">
                            {!line.ecCode ? (
                              <span className="bom-muted-small">Choose a Final Material first</span>
                            ) : options === null ? (
                              <span className="bom-muted-small">Loading BOMs...</span>
                            ) : (
                              <>
                                <select value={line.variantId} onChange={(e) => chooseVariant(line.key, line.ecCode, e.target.value)}>
                                  <option value="">{options.length ? 'Select a BOM' : 'No BOM yet'}</option>
                                  {options.map((item) => {
                                    const used = usedByCodes(item.usedBy);
                                    return (
                                      <option key={item.variantId} value={item.variantId}>
                                        {item.label || item.variantId}
                                        {used.length ? ` - used by ${used.join(', ')}` : ' - not used yet'}
                                      </option>
                                    );
                                  })}
                                </select>
                                <div className="bom-actions-cell" style={{ marginTop: '0.35rem' }}>
                                  {options.length === 0 && (
                                    <button type="button" className="bom-link" onClick={() => goToVariant(`/bom/variants/new?ecCode=${encodeURIComponent(line.ecCode)}`)}>
                                    Create BOM
                                  </button>
                                  )}
                                  {line.variantId && (
                                    <button type="button" className="bom-link" onClick={() => goToVariant(`/bom/variants/${encodeURIComponent(line.variantId)}`)}>
                                      View / edit BOM
                                    </button>
                                  )}
                                  {line.rawCount != null && line.variantId && <span className="bom-muted-small">{line.rawCount} raw materials</span>}
                                </div>
                              </>
                            )}
                          </td>
                          <td>
                            <button type="button" className="em-icon-btn" title="Remove line" onClick={() => removeLine(line.key)}>
                              <Trash2 size={16} />
                            </button>
                            {problems && (
                              <div className="bom-field-error" role="alert">
                                {problems.map((message) => <div key={message}>{message}</div>)}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="bom-sub-actions">
                <button
                  type="button"
                  className="em-secondary-btn"
                  onClick={() => {
                    touch();
                    setLines((current) => [...current, emptyLine()]);
                  }}
                >
                  <Plus size={16} /> Add Final Material
                </button>
              </div>
            </section>
          </fieldset>

          <div className="bom-actions-bar">
            <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom')}>
              <ArrowLeft size={18} /> Back to list
            </button>
            <span className="bom-spacer" />
            {!archived && (
              <button type="submit" className="em-primary-btn" disabled={saving || stale}>
                <Save size={18} />
                {saving ? 'Saving...' : isNew ? 'Create Customer Material' : 'Save changes'}
              </button>
            )}
          </div>

          {!isNew && revisions.length > 0 && (
            <section className="em-section">
              <h3>Revision history</h3>
              <div className="em-table-wrap">
                <table className="em-table">
                  <thead>
                    <tr><th>Revision</th><th>Saved</th><th>Saved by</th></tr>
                  </thead>
                  <tbody>
                    {[...revisions].sort((a, b) => (b.revision || 0) - (a.revision || 0)).map((item) => (
                      <tr key={item.revision}>
                        <td>r{fmt(item.revision)}</td>
                        <td>{formatDateTime(item.savedAt)}</td>
                        <td>{item.savedBy || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </form>
      )}
    </BomShell>
  );
};

export default BomEditor;
