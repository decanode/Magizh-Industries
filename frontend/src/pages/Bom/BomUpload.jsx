import { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, FileSpreadsheet, CheckCircle2, ArrowLeft, RotateCcw } from 'lucide-react';
import { BomShell, ErrorBox } from './BomShell';
import { bomApi, downloadTemplate } from './bomApi';

const MAX_BYTES = 4 * 1024 * 1024;

const readAsBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      resolve(text.includes(',') ? text.split(',')[1] : text);
    };
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.readAsDataURL(file);
  });

// Warnings and errors may be plain strings or { row, message }
const asMessage = (item) => {
  if (typeof item === 'string') return item;
  if (!item) return '';
  return item.row ? `Row ${item.row}: ${item.message}` : item.message || '';
};

const isReused = (variant) =>
  Boolean(variant && (variant.reuse || variant.reused || variant.action === 'reuse' || variant.action === 'reused' || variant.existing || variant.existingVariantId));

const productAction = (product) => {
  if (!product) return '';
  if (product.action) return String(product.action);
  if (product.isNew === true || product.exists === false) return 'create';
  if (product.isNew === false || product.exists === true) return 'update';
  return '';
};

// Upload an Excel BOM: check it first (nothing is saved), read the plan, then confirm.
const BomUpload = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const busyRef = useRef(false);
  const inputRef = useRef(null);

  const run = async (name, work) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(name);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(err.message || 'Something went wrong.');
    } finally {
      busyRef.current = false;
      setBusy('');
    }
  };

  const reset = () => {
    setFile(null);
    setPreview(null);
    setResult(null);
    setError('');
    if (inputRef.current) inputRef.current.value = '';
  };

  const chooseFile = (event) => {
    const chosen = event.target.files?.[0] || null;
    setPreview(null);
    setResult(null);
    setError('');
    if (!chosen) {
      setFile(null);
      return;
    }
    if (!/\.xlsx$/i.test(chosen.name)) {
      setFile(null);
      setError('Please choose an Excel file ending in .xlsx (use the template).');
      event.target.value = '';
      return;
    }
    if (chosen.size > MAX_BYTES) {
      setFile(null);
      setError('This file is larger than 4 MB. Split it into smaller files.');
      event.target.value = '';
      return;
    }
    setFile(chosen);
  };

  const checkFile = () =>
    run('preview', async () => {
      if (!file) throw new Error('Choose an Excel file first.');
      setPreview(null);
      const fileBase64 = await readAsBase64(file);
      const data = await bomApi('/upload/preview', { method: 'POST', body: { fileName: file.name, fileBase64 } });
      setPreview(data);
    });

  const commit = () =>
    run('commit', async () => {
      if (!preview?.valid || !preview.plan) throw new Error('Check the file first and fix all errors.');
      const data = await bomApi('/upload/commit', { method: 'POST', body: { plan: preview.plan } });
      setResult(data);
      setPreview(null);
      setFile(null);
      if (inputRef.current) inputRef.current.value = '';
    });

  const errors = Array.isArray(preview?.errors) ? preview.errors : [];
  const warnings = Array.isArray(preview?.warnings) ? preview.warnings : [];
  const products = Array.isArray(preview?.plan?.products) ? preview.plan.products : [];
  // The server lists only NEW variants in plan.variants; reused ones appear as product lines with reuse = true.
  const newVariants = Array.isArray(preview?.plan?.variants) ? preview.plan.variants : [];
  const reusedById = new Map();
  products.forEach((product) =>
    (Array.isArray(product.lines) ? product.lines : []).forEach((line) => {
      if (line.reuse && line.variantId && !reusedById.has(line.variantId)) {
        reusedById.set(line.variantId, { ecCode: line.ecCode, label: line.label, variantId: line.variantId, existingVariantId: line.variantId, reuse: true, lineCount: line.rawCount });
      }
    })
  );
  const variants = [...newVariants, ...reusedById.values()];
  const reusedCount = reusedById.size;
  // Materials the upload will create (codes are assigned on save) and existing ones it matched by name
  const newMaterials = Array.isArray(preview?.plan?.materials) ? preview.plan.materials : [];
  const matchedMaterials = Array.isArray(preview?.plan?.matched) ? preview.plan.matched : [];
  const createdMaterials = Array.isArray(result?.materials) ? result.materials : [];
  const createdProducts = products.filter((product) => productAction(product).toLowerCase().startsWith('creat')).length;
  const updatedProducts = products.filter((product) => productAction(product).toLowerCase().startsWith('updat')).length;

  return (
    <BomShell isAdmin={isAdmin} title="Upload BOM from Excel">
      <ErrorBox message={error} />

      {result ? (
        <section className="em-section">
          <h3><CheckCircle2 size={20} style={{ verticalAlign: 'middle', marginRight: 6, color: '#065f46' }} />Upload complete</h3>
          <div className="bom-plan-grid">
            <div className="bom-stat green"><span className="bom-stat-value">{result.created?.products ?? 0}</span><span className="bom-stat-label">Customer Materials created</span></div>
            <div className="bom-stat"><span className="bom-stat-value">{result.updated?.products ?? 0}</span><span className="bom-stat-label">Customer Materials updated (new revision)</span></div>
            <div className="bom-stat green"><span className="bom-stat-value">{result.created?.variants ?? 0}</span><span className="bom-stat-label">BOMs created</span></div>
            <div className="bom-stat"><span className="bom-stat-value">{result.updated?.variants ?? 0}</span><span className="bom-stat-label">BOMs updated</span></div>
            <div className="bom-stat green"><span className="bom-stat-value">{result.created?.materials ?? createdMaterials.length}</span><span className="bom-stat-label">New materials created</span></div>
          </div>
          {createdMaterials.length > 0 && (
            <>
              <p className="em-muted">These materials were created in the Material master with automatic numbers. Open the master later to complete any missing details.</p>
              <div className="em-table-wrap" style={{ marginBottom: '0.75rem' }}>
                <table className="em-table">
                  <thead><tr><th>Material code</th><th>Name</th><th>Level</th></tr></thead>
                  <tbody>
                    {createdMaterials.map((material) => (
                      <tr key={material.materialCode}>
                        <td className="em-code">{material.materialCode}</td>
                        <td>{material.materialName}</td>
                        <td>{material.role === 'EC' ? 'Level 2 - Final Material' : 'Level 3 - Raw material'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <div className="bom-sub-actions">
            <button type="button" className="em-primary-btn" onClick={() => navigate('/bom')}><ArrowLeft size={16} /> Go to Customer Material list</button>
            <button type="button" className="em-secondary-btn" onClick={reset}><RotateCcw size={16} /> Upload another file</button>
          </div>
        </section>
      ) : (
        <>
          <section className="em-section">
            <h3>1. Get the template</h3>
            <p className="em-muted">One row per raw material of a Final Material of a Customer Material. Fill the Customer Material, Final Material and raw material NAMES (codes are optional). Materials that do not exist yet are created automatically with a new material number, using the master details in the sheet. Rows of the same Customer Material and Final Material must share the variant label and quantity.</p>
            <button type="button" className="em-secondary-btn" disabled={busy === 'template'} onClick={() => run('template', downloadTemplate)}>
              <Download size={16} /> {busy === 'template' ? 'Downloading...' : 'Download template'}
            </button>
          </section>

          <section className="em-section">
            <h3>2. Choose your file and check it</h3>
            <div className="bom-drop">
              <input ref={inputRef} type="file" accept=".xlsx" disabled={Boolean(busy)} onChange={chooseFile} />
              {file && <span className="bom-file-name"><FileSpreadsheet size={16} style={{ verticalAlign: 'middle' }} /> {file.name}</span>}
              <button type="button" className="em-primary-btn" disabled={!file || Boolean(busy)} onClick={checkFile}>
                {busy === 'preview' ? 'Checking...' : 'Check file'}
              </button>
            </div>
            <p className="bom-muted-small" style={{ marginTop: '0.5rem' }}>Checking saves nothing. Maximum 2000 rows and 4 MB.</p>
          </section>

          {preview && (
            <section className="em-section">
              <h3>3. Result of the check</h3>

              {errors.length > 0 ? (
                <div className="em-error" role="alert">
                  <strong>{errors.length} problem{errors.length === 1 ? '' : 's'} found. Fix them in the Excel file and check again.</strong>
                  <ul>{errors.map((item, index) => <li key={index}>{asMessage(item)}</li>)}</ul>
                </div>
              ) : preview.valid ? (
                <div className="bom-banner ok">The file is valid. Review what will happen, then confirm.</div>
              ) : (
                <div className="em-error">The file cannot be uploaded. No details were given; check the template and try again.</div>
              )}

              {warnings.length > 0 && (
                <div className="bom-banner" style={{ marginTop: '0.75rem' }}>
                  <div>
                    <strong>Notes ({warnings.length})</strong>
                    <ul style={{ margin: '0.3rem 0 0', paddingLeft: '1.1rem' }}>{warnings.map((item, index) => <li key={index}>{asMessage(item)}</li>)}</ul>
                  </div>
                </div>
              )}

              {(products.length > 0 || variants.length > 0) && (
                <>
                  <div className="bom-plan-grid" style={{ marginTop: '1rem' }}>
                    <div className="bom-stat"><span className="bom-stat-value">{products.length}</span><span className="bom-stat-label">Customer Materials in file{createdProducts + updatedProducts > 0 ? ` (${createdProducts} new, ${updatedProducts} updated)` : ''}</span></div>
                    <div className="bom-stat green"><span className="bom-stat-value">{variants.length - reusedCount}</span><span className="bom-stat-label">BOMs to create</span></div>
                    <div className="bom-stat"><span className="bom-stat-value">{reusedCount}</span><span className="bom-stat-label">Existing BOMs reused</span></div>
                    <div className={`bom-stat ${newMaterials.length > 0 ? 'amber' : ''}`}><span className="bom-stat-value">{newMaterials.length}</span><span className="bom-stat-label">New materials to create</span></div>
                    <div className="bom-stat"><span className="bom-stat-value">{matchedMaterials.length}</span><span className="bom-stat-label">Existing materials found by name</span></div>
                  </div>

                  {products.length > 0 && (
                    <div className="em-table-wrap" style={{ marginBottom: '0.75rem' }}>
                      <table className="em-table">
                        <thead><tr><th>Customer Material</th><th>Name</th><th>What happens</th><th>Final Material lines</th></tr></thead>
                        <tbody>
                          {products.map((product, index) => (
                            <tr key={product.sycdCode || index}>
                              <td className="em-code">{product.sycdCode}</td>
                              <td>{product.name || '-'}</td>
                              <td>{productAction(product) || '-'}</td>
                              <td>{Array.isArray(product.lines) ? product.lines.length : product.lineCount ?? '-'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {newMaterials.length > 0 && (
                    <div style={{ marginBottom: '0.75rem' }}>
                      <strong>Materials that will be created (number assigned on save)</strong>
                      <div className="em-table-wrap">
                        <table className="em-table">
                          <thead><tr><th>Level</th><th>Name</th><th>Class</th><th>Category</th><th>Cat No</th><th>HSN</th><th>Supplier</th><th>GST</th><th className="bom-right">Cost</th><th>Unit</th></tr></thead>
                          <tbody>
                            {newMaterials.map((material) => (
                              <tr key={material.ref}>
                                <td>{material.role === 'EC' ? '2 - Final Material' : '3 - Raw'}</td>
                                <td><strong>{material.materialName}</strong></td>
                                <td>{material.class}</td>
                                <td>{material.category}</td>
                                <td>{material.catNo || '-'}</td>
                                <td>{material.hsnCode || '-'}</td>
                                <td>{material.supplierName || material.supplierCode || '-'}</td>
                                <td>{material.igst ? `IGST ${material.igst}%` : material.cgst ? `${material.cgst}% + ${material.sgst}%` : '-'}</td>
                                <td className="bom-right">{material.costPerItem || '-'}</td>
                                <td>{material.unit}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {matchedMaterials.length > 0 && (
                    <details style={{ marginBottom: '0.75rem' }}>
                      <summary>{matchedMaterials.length} existing material(s) found by name</summary>
                      <div className="em-table-wrap">
                        <table className="em-table">
                          <thead><tr><th>Code</th><th>Name</th><th>Level</th></tr></thead>
                          <tbody>
                            {matchedMaterials.map((material) => (
                              <tr key={`${material.role}-${material.materialCode}`}>
                                <td className="em-code">{material.materialCode}</td>
                                <td>{material.materialName}</td>
                                <td>{material.role === 'EC' ? '2 - Final Material' : '3 - Raw'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  )}

                  {variants.length > 0 && (
                    <div className="em-table-wrap">
                      <table className="em-table">
                        <thead><tr><th>Final Material</th><th>BOM</th><th>What happens</th><th>Raw materials</th></tr></thead>
                        <tbody>
                          {variants.map((variant, index) => (
                            <tr key={variant.variantId || `${variant.ecCode}-${variant.label}-${index}`}>
                              <td className="em-code">{variant.ecCode || variant.ecName || 'New Final Material'}</td>
                              <td>{variant.label || variant.variantId || '-'}</td>
                              <td>{isReused(variant) ? `Reuse ${variant.existingVariantId || variant.variantId || ''}`.trim() : 'Create new'}</td>
                              <td>{Array.isArray(variant.lines) ? variant.lines.length : variant.lineCount ?? '-'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}

              <div className="bom-sub-actions">
                <button type="button" className="em-primary-btn" disabled={preview.valid !== true || errors.length > 0 || Boolean(busy)} onClick={commit}>
                  {busy === 'commit' ? 'Saving...' : 'Confirm and save'}
                </button>
                <button type="button" className="em-secondary-btn" disabled={Boolean(busy)} onClick={reset}>Start over</button>
              </div>
            </section>
          )}

          <div className="bom-actions-bar">
            <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom')}><ArrowLeft size={18} /> Back to list</button>
          </div>
        </>
      )}
    </BomShell>
  );
};

export default BomUpload;
