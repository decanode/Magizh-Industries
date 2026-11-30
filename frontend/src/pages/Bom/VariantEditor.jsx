import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useNavigate, useParams, useSearchParams, useLocation } from 'react-router-dom';
import { Save, Plus, Trash2, ArrowLeft, Search, Archive } from 'lucide-react';
import Popup from '../../components/popup';
import SearchSelect from '../../components/SearchSelect';
import { BomShell, ErrorBox } from './BomShell';
import { bomApi, fetchMasterMaterials, usedByCodes, isQtyInput } from './bomApi';

const emptyLine = () => ({ key: crypto.randomUUID(), materialCode: '', materialName: '', unit: '', qty: '', note: '' });

const fromServerLines = (lines = []) =>
  lines.map((line) => ({
    key: crypto.randomUUID(),
    materialCode: line.materialCode,
    materialName: line.materialName || '',
    unit: line.unit || '',
    qty: String(line.qtyPerUnit ?? ''),
    note: line.note || ''
  }));

// Create or change one Final Material variant: its label and the raw materials (and quantities) needed for ONE Final Material.
const VariantEditor = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { variantId: idParam } = useParams();
  const isNew = idParam === 'new';
  const returnTo = searchParams.get('returnTo') || '';
  const newEcCode = searchParams.get('ecCode') || '';

  const [variant, setVariant] = useState(null);
  const [usedBy, setUsedBy] = useState([]);
  const [ecCode, setEcCode] = useState(newEcCode);
  const [ecName, setEcName] = useState('');
  const [label, setLabel] = useState('');
  const [lines, setLines] = useState([emptyLine()]);
  const [masters, setMasters] = useState([]);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errorList, setErrorList] = useState([]);
  const [notice, setNotice] = useState(location.state?.notice || '');
  const [showErrors, setShowErrors] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [matches, setMatches] = useState(null);
  const [matching, setMatching] = useState(false);
  const [sharedPopup, setSharedPopup] = useState(null); // { usedBy: [codes] }
  const [cloneLabel, setCloneLabel] = useState('');
  const [duplicatePopup, setDuplicatePopup] = useState(null); // matching variants found before creating
  const [archivePopup, setArchivePopup] = useState(false);
  const busyRef = useRef(false);

  const archived = variant?.status === 'archived';
  const rawMasters = useMemo(() => masters.filter((item) => item.materialFlow === 'BOM'), [masters]);
  const masterByCode = useMemo(() => new Map(masters.map((item) => [item.materialCode, item])), [masters]);

  useEffect(() => {
    let cancelled = false;
    fetchMasterMaterials()
      .then((list) => !cancelled && setMasters(list))
      .catch((err) => !cancelled && setError(`Could not load the material list: ${err.message}`));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (isNew) return undefined;
    let cancelled = false;
    setLoading(true);
    bomApi(`/variants/${encodeURIComponent(idParam)}`)
      .then((data) => {
        if (cancelled) return;
        if (!data.item) throw new Error('BOM not found');
        setVariant(data.item);
        setEcCode(data.item.ecCode);
        setEcName(data.item.ecName || '');
        setLabel(data.item.label || '');
        setLines(data.item.lines?.length ? fromServerLines(data.item.lines) : [emptyLine()]);
        setUsedBy(Array.isArray(data.usedBy) ? data.usedBy : []);
        setDirty(false);
      })
      .catch((err) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [idParam, isNew]);

  // For a new variant the Final Material name comes from the master list
  useEffect(() => {
    if (isNew && ecCode) setEcName(masterByCode.get(ecCode)?.materialName || '');
  }, [isNew, ecCode, masterByCode]);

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
    setMatches(null);
  };

  const updateLine = (key, changes) => {
    touch();
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...changes } : line)));
  };
  const removeLine = (key) => {
    touch();
    setLines((current) => (current.length === 1 ? [emptyLine()] : current.filter((line) => line.key !== key)));
  };

  const validation = useMemo(() => {
    const result = { fields: {}, general: [], byLine: {} };
    if (!ecCode) result.general.push('This BOM has no Final Material. Go back and start from a Final Material line.');
    if (!label.trim()) result.fields.label = 'Enter a label so people can tell BOMs apart (for example "EC28 - Rev A").';
    const used = lines.filter((line) => line.materialCode || line.qty);
    if (used.length === 0) result.general.push('Add at least one raw material.');
    const seen = new Map();
    used.forEach((line) => line.materialCode && seen.set(line.materialCode, (seen.get(line.materialCode) || 0) + 1));
    used.forEach((line) => {
      const problems = [];
      if (!line.materialCode) problems.push('Choose a raw material.');
      else if (line.materialCode === ecCode) problems.push('A BOM cannot contain its own Final Material.');
      else if (seen.get(line.materialCode) > 1) problems.push('This material is already on another line.');
      const qty = Number(line.qty);
      if (!line.qty || !Number.isFinite(qty) || qty <= 0) problems.push('Quantity per Final Material must be greater than 0.');
      if (problems.length) result.byLine[line.key] = problems;
    });
    result.ok = !result.fields.label && result.general.length === 0 && Object.keys(result.byLine).length === 0;
    return result;
  }, [ecCode, label, lines]);

  const payloadLines = () =>
    lines
      .filter((line) => line.materialCode || line.qty)
      .map((line) => ({ materialCode: line.materialCode, qtyPerUnit: Number(line.qty), ...(line.note.trim() ? { note: line.note.trim() } : {}) }));

  const showFailure = (err) => {
    setError(err.message);
    setErrorList(err.errors || []);
  };

  // Where to go once a variant is ready: back to the Customer Material that asked for it, or to the variant itself
  const finish = useCallback(
    (variantId, message) => {
      setDirty(false);
      if (returnTo) {
        navigate(`${returnTo}${returnTo.includes('?') ? '&' : '?'}restore=1&pickVariant=${encodeURIComponent(variantId)}`, { replace: true });
      } else {
        navigate(`/bom/variants/${encodeURIComponent(variantId)}`, { replace: true, state: { notice: message } });
      }
    },
    [navigate, returnTo]
  );

  const guarded = async (work) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setSaving(true);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy(false);
      setSaving(false);
    }
  };

  const createVariant = () =>
    guarded(async () => {
      try {
        const data = await bomApi('/variants', { method: 'POST', body: { ecCode, label: label.trim(), lines: payloadLines() } });
        finish(data.item.variantId, 'BOM created.');
      } catch (err) {
        showFailure(err);
      }
    });

  const handleSave = async () => {
    if (busyRef.current || archived) return;
    setShowErrors(true);
    setError('');
    setErrorList([]);
    setNotice('');
    if (!validation.ok) {
      setError('Please fix the highlighted problems, then save again.');
      return;
    }

    if (isNew) {
      // Hint at reuse first: an identical variant may already exist
      let found = [];
      busyRef.current = true;
      setBusy(true);
      try {
        const data = await bomApi('/variants/match', { method: 'POST', body: { ecCode, lines: payloadLines().map(({ materialCode, qtyPerUnit }) => ({ materialCode, qtyPerUnit })) } });
        found = Array.isArray(data.items) ? data.items : [];
      } catch {
        found = []; // the hint is optional - never block saving because of it
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
      if (found.length) {
        setDuplicatePopup(found);
        return;
      }
      createVariant();
      return;
    }

    saveExisting(false);
  };

  const saveExisting = (confirmSharedEdit) =>
    guarded(async () => {
      try {
        await bomApi(`/variants/${encodeURIComponent(idParam)}`, {
          method: 'PUT',
          body: { label: label.trim(), lines: payloadLines(), ...(confirmSharedEdit ? { confirmSharedEdit: true } : {}) }
        });
        setSharedPopup(null);
        setDirty(false);
        setShowErrors(false);
        const data = await bomApi(`/variants/${encodeURIComponent(idParam)}`);
        setVariant(data.item);
        setLines(data.item.lines?.length ? fromServerLines(data.item.lines) : [emptyLine()]);
        setUsedBy(Array.isArray(data.usedBy) ? data.usedBy : []);
        setNotice(confirmSharedEdit ? 'Saved. The change applies to every Customer Material that uses this BOM.' : 'Saved.');
      } catch (err) {
        if (err.code === 'SHARED_VARIANT') {
          const codes = usedByCodes(err.details?.usedBy);
          setCloneLabel(`${label.trim()} (copy)`);
          setSharedPopup({ usedBy: codes.length ? codes : usedByCodes(usedBy) });
        } else {
          setSharedPopup(null);
          showFailure(err);
        }
      }
    });

  // "Create a new BOM just for this Customer Material": copy the shared BOM, then apply the edits to the copy
  const cloneAndEdit = () =>
    guarded(async () => {
      if (!cloneLabel.trim()) return;
      let cloneId = '';
      try {
        const cloned = await bomApi(`/variants/${encodeURIComponent(idParam)}/clone`, { method: 'POST', body: { label: cloneLabel.trim() } });
        cloneId = cloned.item.variantId;
        await bomApi(`/variants/${encodeURIComponent(cloneId)}`, { method: 'PUT', body: { label: cloneLabel.trim(), lines: payloadLines() } });
        setSharedPopup(null);
        finish(cloneId, 'New BOM created from your changes. The original BOM was not changed.');
      } catch (err) {
        setSharedPopup(null);
        if (cloneId) {
          // The copy exists but your edits did not reach it: open it so nothing is lost silently
          setDirty(false);
          navigate(`/bom/variants/${encodeURIComponent(cloneId)}${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`, {
            replace: true,
            state: { notice: `A copy (${cloneId}) was created, but your changes could not be applied to it (${err.message}). Please edit and save it here.` }
          });
        } else {
          showFailure(err);
        }
      }
    });

  const findMatches = async () => {
    if (matching) return;
    setShowErrors(true);
    const complete = lines.filter((line) => line.materialCode && Number(line.qty) > 0);
    if (!ecCode || complete.length === 0) {
      setError('Add at least one raw material with a quantity before looking for matching BOMs.');
      return;
    }
    setError('');
    setMatching(true);
    try {
      const data = await bomApi('/variants/match', {
        method: 'POST',
        body: { ecCode, lines: complete.map((line) => ({ materialCode: line.materialCode, qtyPerUnit: Number(line.qty) })) }
      });
      setMatches((Array.isArray(data.items) ? data.items : []).filter((item) => item.variantId !== idParam));
    } catch (err) {
      showFailure(err);
    } finally {
      setMatching(false);
    }
  };

  const archive = () =>
    guarded(async () => {
      try {
        await bomApi(`/variants/${encodeURIComponent(idParam)}/archive`, { method: 'POST' });
        setArchivePopup(false);
        setDirty(false);
        navigate(returnTo || '/bom', { replace: true });
      } catch (err) {
        setArchivePopup(false);
        if (err.code === 'IN_USE') {
          setError(`This BOM cannot be archived because it is still in use. ${err.message}`);
        } else {
          showFailure(err);
        }
      }
    });

  const goBack = () => navigate(returnTo ? `${returnTo}${returnTo.includes('?') ? '&' : '?'}restore=1` : '/bom');

  const usedCodes = usedByCodes(usedBy);
  const title = isNew ? 'New BOM' : `BOM ${idParam}`;

  return (
    <BomShell isAdmin={isAdmin} title={title}>
      <ErrorBox message={error} errors={errorList} />
      {notice && <div className="bom-banner ok">{notice}</div>}
      {archived && <div className="bom-banner">This BOM is archived and cannot be changed or picked for new lines.</div>}
      {usedCodes.length > 1 && !archived && (
        <div className="bom-banner">
          This BOM is shared by {usedCodes.length} Customer Materials ({usedCodes.join(', ')}). Changing it changes all of them, and they share the same stock.
        </div>
      )}

      {loading ? (
        <p className="em-muted">Loading...</p>
      ) : !ecCode ? (
        <p className="em-muted">No Final Material was given for this BOM. Open the Customer Material, choose a Final Material and use "Create BOM" there.</p>
      ) : (
        <form
          className="em-form bom-wide"
          onSubmit={(event) => {
            event.preventDefault();
            handleSave();
          }}
        >
          <fieldset className="em-fieldset" disabled={busy || archived}>
            <section className="em-section">
              <h3>BOM</h3>
              <div className="em-grid">
                <label>
                  Final Material
                  <input value={ecName ? `${ecCode} - ${ecName}` : ecCode} readOnly />
                </label>
                <label>
                  Label *
                  <input
                    className={showErrors && validation.fields.label ? 'bom-input-bad' : ''}
                    value={label}
                    maxLength={80}
                    placeholder="e.g. EC28 - Rev A"
                    onChange={(e) => {
                      touch();
                      setLabel(e.target.value);
                    }}
                  />
                  {showErrors && validation.fields.label && <span className="bom-field-error">{validation.fields.label}</span>}
                </label>
              </div>
              {!isNew && (
                <p className="bom-muted-small" style={{ marginTop: '0.75rem' }}>
                  Used by: {usedCodes.length ? usedCodes.join(', ') : 'no Customer Material yet'}
                </p>
              )}
            </section>

            <section className="em-section">
              <h3>Raw materials for one Final Material</h3>
              {showErrors && validation.general.length > 0 && <p className="bom-field-error">{validation.general.join(' ')}</p>}
              <div className="em-table-wrap">
                <table className="em-table bom-lines-table bom-raw-lines">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th className="bom-col-wide">Raw material</th>
                      <th className="bom-col-qty">Qty per Final Material</th>
                      <th>Unit</th>
                      <th>Note</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, index) => {
                      const problems = showErrors ? validation.byLine[line.key] : null;
                      const master = masterByCode.get(line.materialCode);
                      const unit = master?.unit || line.unit;
                      const name = master?.materialName || line.materialName;
                      return (
                        <tr key={line.key} className={problems ? 'bom-row-error' : ''}>
                          <td>{index + 1}</td>
                          <td className="bom-col-wide">
                            <SearchSelect
                              options={rawMasters}
                              selectedLabel={line.materialCode ? `${line.materialCode}${name ? ` - ${name}` : ''}` : ''}
                              placeholder="Search raw material by code, name or cat no"
                              matches={(option, query) => [option.materialCode, option.materialName, option.catNo].some((value) => String(value || '').toLowerCase().includes(query))}
                              onSelect={(option) => updateLine(line.key, { materialCode: option.materialCode, materialName: option.materialName || '', unit: option.unit || '' })}
                              getKey={(option) => option.id || option.materialCode}
                              renderOption={(option) => (
                                <span className="so-material-option">
                                  <span>{option.materialCode} - {option.materialName}</span>
                                  <small>{option.catNo ? `Cat ${option.catNo} · ` : ''}{option.unit || ''}</small>
                                </span>
                              )}
                              emptyText={rawMasters.length ? 'No matching raw material' : 'No raw materials loaded'}
                            />
                            {master?.supplierName && (
                              <div className="bom-muted-small" style={{ marginTop: '0.3rem' }}>Supplier: {master.supplierNo ? `${master.supplierNo} - ` : ''}{master.supplierName}</div>
                            )}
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
                          <td className="bom-nowrap">{unit || '-'}</td>
                          <td>
                            <input value={line.note} maxLength={120} placeholder="optional" onChange={(e) => updateLine(line.key, { note: e.target.value })} />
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
                  <Plus size={16} /> Add raw material
                </button>
                <button type="button" className="em-secondary-btn" disabled={matching} onClick={findMatches}>
                  <Search size={16} /> {matching ? 'Searching...' : 'Find matching BOMs'}
                </button>
              </div>

              {matches && (
                matches.length === 0 ? (
                  <p className="bom-banner ok" style={{ marginTop: '0.75rem' }}>No other BOM of this Final Material has the same raw materials and quantities.</p>
                ) : (
                  <>
                    <p className="bom-banner info" style={{ marginTop: '0.75rem' }}>
                      These variants already have exactly the same raw materials. Reusing one keeps stock and BOM in one place.
                    </p>
                    <ul className="bom-match-list">
                      {matches.map((item) => (
                        <li key={item.variantId}>
                          <span>
                            <strong>{item.label || item.variantId}</strong> <span className="bom-muted-small">({item.variantId})</span>
                            {usedByCodes(item.usedBy).length > 0 && <span className="bom-muted-small"> · used by {usedByCodes(item.usedBy).join(', ')}</span>}
                          </span>
                          <span className="bom-actions-cell">
                            {returnTo && (
                              <button type="button" className="bom-small-btn" onClick={() => finish(item.variantId, '')}>Use this one</button>
                            )}
                            <button type="button" className="bom-small-btn" onClick={() => window.open(`/bom/variants/${encodeURIComponent(item.variantId)}`, '_blank')}>Open</button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )
              )}
            </section>
          </fieldset>

          <div className="bom-actions-bar">
            <button type="button" className="em-secondary-btn" disabled={busy} onClick={goBack}>
              <ArrowLeft size={18} /> {returnTo ? 'Back to Customer Material' : 'Back'}
            </button>
            {!isNew && !archived && (
              <button type="button" className="em-secondary-btn" disabled={busy} onClick={() => setArchivePopup(true)}>
                <Archive size={18} /> Archive BOM
              </button>
            )}
            <span className="bom-spacer" />
            {!archived && (
              <button type="submit" className="em-primary-btn" disabled={busy}>
                <Save size={18} />
                {saving || busy ? 'Saving...' : isNew ? 'Create BOM' : 'Save changes'}
              </button>
            )}
          </div>
        </form>
      )}

      <Popup
        isOpen={Boolean(sharedPopup)}
        onClose={() => !busy && setSharedPopup(null)}
        onConfirm={() => !busy && saveExisting(true)}
        title="This BOM is shared"
        type="warning"
        message={`Used by ${(sharedPopup?.usedBy || []).join(', ') || 'more than one Customer Material'}. Change it for all of them, or create a new BOM just for this Customer Material?`}
        confirmText={busy ? 'Working...' : 'Change for all'}
        cancelText="Cancel"
      >
        <div className="bom-popup-extra">
          <label className="bom-muted-small">
            Label for the new variant
            <input className="bom-popup-input" value={cloneLabel} maxLength={80} onChange={(e) => setCloneLabel(e.target.value)} />
          </label>
          <button type="button" className="em-secondary-btn" disabled={busy || !cloneLabel.trim()} onClick={cloneAndEdit}>
            Create BOM instead
          </button>
        </div>
      </Popup>

      <Popup
        isOpen={Boolean(duplicatePopup)}
        onClose={() => setDuplicatePopup(null)}
        onConfirm={() => {
          setDuplicatePopup(null);
          createVariant();
        }}
        title="An identical BOM exists"
        type="info"
        message="These BOMs already have the same raw materials and quantities. Reuse one instead of creating a duplicate, unless you really need separate stock."
        confirmText="Create anyway"
        cancelText="Cancel"
      >
        <ul className="bom-match-list">
          {(duplicatePopup || []).map((item) => (
            <li key={item.variantId}>
              <span>
                <strong>{item.label || item.variantId}</strong>
                {usedByCodes(item.usedBy).length > 0 && <span className="bom-muted-small"> · used by {usedByCodes(item.usedBy).join(', ')}</span>}
              </span>
              {returnTo && (
                <button type="button" className="bom-small-btn" onClick={() => { setDuplicatePopup(null); finish(item.variantId, ''); }}>
                  Use this one
                </button>
              )}
            </li>
          ))}
        </ul>
      </Popup>

      <Popup
        isOpen={archivePopup}
        onClose={() => !busy && setArchivePopup(false)}
        onConfirm={() => !busy && archive()}
        title="Archive BOM"
        type="danger"
        message="Archived BOMs can no longer be picked for new lines. A BOM that is in use or still has stock cannot be archived."
        confirmText={busy ? 'Archiving...' : 'Archive'}
        cancelText="Keep"
      />
    </BomShell>
  );
};

export default VariantEditor;
