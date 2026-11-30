import { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Download, Upload, CheckCircle2 } from 'lucide-react';
import { BomShell, ErrorBox } from './BomShell';
import { apiCall, downloadPriceTemplate } from './bomApi';

const KINDS = [
  { value: 'supplier', label: 'Supplier prices (raw materials)' },
  { value: 'customer', label: 'Customer prices (Final Materials)' }
];
const MAX_BYTES = 4 * 1024 * 1024;
const money = (value) => Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

const toBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });

// Upload many prices from Excel: download the template, upload, check the preview, then confirm. All or nothing.
const PriceUpload = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [kind, setKind] = useState('supplier');
  const [file, setFile] = useState(null);
  const [payload, setPayload] = useState(null);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  const inputRef = useRef(null);

  const reset = () => { setFile(null); setPayload(null); setPreview(null); setResult(null); setError(''); if (inputRef.current) inputRef.current.value = ''; };
  const changeKind = (value) => { reset(); setKind(value); };

  const chooseFile = async (event) => {
    const chosen = event.target.files?.[0];
    setPreview(null); setResult(null); setError('');
    if (!chosen) return;
    if (!/\.xlsx$/i.test(chosen.name)) { setError('Choose an Excel .xlsx file (use the template).'); return; }
    if (chosen.size > MAX_BYTES) { setError('The file is larger than 4 MB.'); return; }
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const fileBase64 = await toBase64(chosen);
      const body = { fileName: chosen.name, fileBase64 };
      setFile(chosen);
      setPayload(body);
      setPreview(await apiCall(`/price-upload/${kind}/preview`, { method: 'POST', body }));
    } catch (err) {
      setError(err.errors?.length ? err.errors.join('; ') : err.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!payload || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const data = await apiCall(`/price-upload/${kind}/commit`, { method: 'POST', body: payload });
      setResult(data);
      setPreview(null);
      setPayload(null);
    } catch (err) {
      setError(err.errors?.length ? err.errors.join('; ') : err.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const isSupplier = kind === 'supplier';

  return (
    <BomShell isAdmin={isAdmin} title="Upload Prices from Excel">
      <div className="em-toolbar">
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom')}><ArrowLeft size={18} /> Back to BOM</button>
      </div>

      <section className="em-section">
        <div className="em-tabs" role="tablist">
          {KINDS.map((item) => (
            <button key={item.value} type="button" role="tab" aria-selected={kind === item.value} className={`em-tab ${kind === item.value ? 'active' : ''}`} onClick={() => changeKind(item.value)}>
              {item.label}
            </button>
          ))}
        </div>
        <p className="em-muted" style={{ marginTop: '0.75rem' }}>
          One row per price. Give the {isSupplier ? 'Supplier' : 'Customer'} No or exact name, and the Material Code or exact name. Nothing is saved until you confirm the preview, and if any row has an error nothing is saved at all.
        </p>
        <div className="em-toolbar">
          <button type="button" className="em-secondary-btn" onClick={() => downloadPriceTemplate(kind).catch((err) => setError(err.message))}>
            <Download size={18} /> Download template
          </button>
          <label className="em-primary-btn" style={{ cursor: busy ? 'wait' : 'pointer' }}>
            <Upload size={18} /> {busy && !preview ? 'Reading...' : 'Choose Excel file'}
            <input ref={inputRef} type="file" accept=".xlsx" onChange={chooseFile} disabled={busy} style={{ display: 'none' }} />
          </label>
          {file && <span className="bom-muted-small">{file.name}</span>}
        </div>
      </section>

      <ErrorBox message={error} />

      {result && (
        <div className="bom-banner ok">
          <CheckCircle2 size={16} /> Saved {result.created} {isSupplier ? 'supplier' : 'customer'} price{result.created === 1 ? '' : 's'}.{' '}
          <button type="button" className="bom-link" onClick={() => navigate(isSupplier ? '/bom/supplier-prices' : '/bom/customer-prices')}>View prices</button>
        </div>
      )}

      {preview && (
        <section className="em-section">
          {preview.valid ? (
            <div className="bom-banner ok">{preview.rowCount} row{preview.rowCount === 1 ? '' : 's'} checked. All are valid. Review and confirm to save.</div>
          ) : (
            <div className="em-error" role="alert">
              Fix these problems in the file and upload it again. Nothing was saved.
              <ul>{preview.errors.slice(0, 50).map((item, index) => <li key={index}>Row {item.row}: {item.message}</li>)}</ul>
              {preview.errors.length > 50 && <p>...and {preview.errors.length - 50} more.</p>}
            </div>
          )}
          {preview.items.length > 0 && (
            <div className="em-table-wrap">
              <table className="em-table">
                <thead>
                  <tr><th>Row</th><th>{isSupplier ? 'Supplier' : 'Customer'}</th><th>Material</th><th>Part no.</th><th className="bom-right">Price</th>{!isSupplier && <th className="bom-right">Final</th>}<th>Valid</th>{isSupplier && <th>Preferred</th>}</tr>
                </thead>
                <tbody>
                  {preview.items.map((item) => (
                    <tr key={item.row}>
                      <td>{item.row}</td><td>{item.party}</td><td>{item.materialCode}</td><td>{item.partNo || '-'}</td>
                      <td className="bom-right">{money(item.price)}</td>
                      {!isSupplier && <td className="bom-right">{money(item.finalPrice)}</td>}
                      <td className="bom-nowrap">{item.validFrom} to {item.validTo || 'open'}</td>
                      {isSupplier && <td>{item.preferred ? 'Yes' : ''}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="em-toolbar">
            <button type="button" className="em-primary-btn" disabled={!preview.valid || busy} onClick={commit}>{busy ? 'Saving...' : 'Confirm and save'}</button>
            <button type="button" className="em-secondary-btn" disabled={busy} onClick={reset}>Cancel</button>
          </div>
        </section>
      )}
    </BomShell>
  );
};

export default PriceUpload;
