import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Plus, Upload, BarChart3, Tag, Network } from 'lucide-react';
import Popup from '../../components/popup';
import { BomShell, ErrorBox } from './BomShell';
import { bomApi, formatDateTime } from './bomApi';

const STATUS_TABS = [
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
  { value: 'all', label: 'All' }
];

// The list of Customer Material products with their BOM revision, plus the entry points to upload and the tracker.
const BomList = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('active');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toArchive, setToArchive] = useState(null);
  const [archiving, setArchiving] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const archivingRef = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    const query = `?search=${encodeURIComponent(search)}${status === 'all' ? '' : `&status=${status}`}`;
    bomApi(`/products${query}`)
      .then((data) => !cancelled && setItems(Array.isArray(data.items) ? data.items : []))
      .catch((err) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [search, status, reloadTick]);

  const confirmArchive = useCallback(async () => {
    if (!toArchive || archivingRef.current) return;
    archivingRef.current = true;
    setArchiving(true);
    try {
      await bomApi(`/products/${encodeURIComponent(toArchive.sycdCode)}/archive`, { method: 'POST' });
      setToArchive(null);
      setReloadTick((tick) => tick + 1);
    } catch (err) {
      setToArchive(null);
      setError(err.message);
    } finally {
      archivingRef.current = false;
      setArchiving(false);
    }
  }, [toArchive]);

  return (
    <BomShell isAdmin={isAdmin} title="Bill of Materials">
      <div className="em-toolbar">
        <div className="em-search">
          <Search size={18} />
          <input
            type="text"
            placeholder="Search by Customer Material No., name or customer..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        <div className="em-tabs" role="tablist">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={status === tab.value}
              className={`em-tab ${status === tab.value ? 'active' : ''}`}
              onClick={() => setStatus(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="em-toolbar">
        <button type="button" className="em-primary-btn" onClick={() => navigate('/bom/products/new')}>
          <Plus size={18} /> New Customer Material
        </button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom/upload')}>
          <Upload size={18} /> Upload from Excel
        </button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom/tracker')}>
          <BarChart3 size={18} /> BOM Tracker
        </button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom/supplier-prices')}>
          <Tag size={18} /> Supplier Prices
        </button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom/customer-prices')}>
          <Tag size={18} /> Customer Prices
        </button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom/relationships')}>
          <Network size={18} /> Relationships
        </button>
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/bom/price-upload')}>
          <Upload size={18} /> Upload Prices
        </button>
      </div>

      <ErrorBox message={error} />

      {loading ? (
        <p className="em-muted">Loading Customer Materials...</p>
      ) : items.length === 0 ? (
        <p className="em-muted">
          {search || status !== 'active' ? 'No Customer Materials match your search.' : 'No Customer Materials yet. Click "New Customer Material" or "Upload from Excel" to add the first one.'}
        </p>
      ) : (
        <div className="em-table-wrap">
          <table className="em-table">
            <thead>
              <tr>
                <th>Customer Material</th>
                <th>Name</th>
                <th>Customer</th>
                <th>Final Materials</th>
                <th>Revision</th>
                <th>Status</th>
                <th>Updated</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.sycdCode} className="em-clickable" onClick={() => navigate(`/bom/products/${encodeURIComponent(item.sycdCode)}`)}>
                  <td className="em-code">{item.sycdCode}</td>
                  <td>{item.name || '-'}</td>
                  <td>{item.customerNo ? `${item.customerNo} - ` : ''}{item.customer || '-'}</td>
                  <td>{item.ecCount ?? 0}</td>
                  <td>r{item.revision ?? 1}</td>
                  <td>
                    <span className={`bom-status-pill ${item.status === 'active' ? 'green' : 'grey'}`}>{item.status}</span>
                  </td>
                  <td className="bom-nowrap">{formatDateTime(item.updatedAt)}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {item.status === 'active' && (
                      <button type="button" className="bom-small-btn danger" disabled={archiving} onClick={() => setToArchive(item)}>
                        Archive
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Popup
        isOpen={Boolean(toArchive)}
        onClose={() => !archiving && setToArchive(null)}
        onConfirm={confirmArchive}
        title="Archive Customer Material"
        message={`Archive ${toArchive?.sycdCode || ''}? It will no longer be offered for new sales orders. Its history is kept.`}
        type="warning"
        confirmText={archiving ? 'Archiving...' : 'Archive'}
        cancelText="Keep"
      />
    </BomShell>
  );
};

export default BomList;
