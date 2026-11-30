import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Plus } from 'lucide-react';
import { Pagination } from '../../components/popup';
import { BomShell, ErrorBox } from '../Bom/BomShell';
import { purchaseApi } from './purchaseApi';

const PAGE_SIZE = 10;

// One list screen for every purchase document: search, status tabs, paging, click a row to open it.
// columns: [{ label, render(item), className? }]
const DocList = ({ api = purchaseApi, extraActions, isAdmin, title, path, tabs, columns, rowPath, searchHint, newLabel, newPath, emptyText }) => {
  const navigate = useNavigate();
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => { setSearch(searchInput); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api(`${path}?search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}&page=${page}&pageSize=${PAGE_SIZE}`)
      .then((data) => { if (!cancelled) { setItems(data.items); setTotalPages(data.totalPages); } })
      .catch((err) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [path, search, status, page]);

  return (
    <BomShell isAdmin={isAdmin} title={title}>
      <div className="em-toolbar">
        <div className="em-search">
          <Search size={18} />
          <input type="text" placeholder={searchHint} value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
        </div>
        <div className="em-tabs" role="tablist">
          {tabs.map((tab) => (
            <button key={tab.value} type="button" role="tab" aria-selected={status === tab.value} className={`em-tab ${status === tab.value ? 'active' : ''}`} onClick={() => { setStatus(tab.value); setPage(1); }}>
              {tab.label}
            </button>
          ))}
        </div>
        {newPath && (
          <button type="button" className="em-primary-btn" onClick={() => navigate(newPath)}><Plus size={18} /> {newLabel}</button>
        )}
        {extraActions}
      </div>

      <ErrorBox message={error} />

      {loading ? (
        <p className="em-muted">Loading...</p>
      ) : items.length === 0 ? (
        <p className="em-muted">{emptyText}</p>
      ) : (
        <div className="em-table-wrap">
          <table className="em-table">
            <thead><tr>{columns.map((column) => <th key={column.label} className={column.className}>{column.label}</th>)}</tr></thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="em-clickable" onClick={() => navigate(rowPath(item))}>
                  {columns.map((column) => <td key={column.label} className={column.className}>{column.render(item)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} />
    </BomShell>
  );
};

export default DocList;
