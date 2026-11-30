import { useEffect, useState } from 'react';

const API_URL = import.meta.env.VITE_API_URL || '/api';

// Dropdown fed by the Customer or Supplier master (kind = 'customers' | 'suppliers').
// value = master record id. onChange receives { id, code, name } (or { id: '', code: '', name: '' } when cleared).
const PartySelect = ({ kind, value, onChange, disabled = false, className = '', emptyLabel = 'Not linked', currentLabel = '' }) => {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const headers = { Authorization: `Bearer ${sessionStorage.getItem('token')}` };
    (async () => {
      try {
        const all = [];
        let page = 1;
        let totalPages = 1;
        do {
          const response = await fetch(`${API_URL}/${kind}?page=${page}&pageSize=50`, { headers });
          if (!response.ok) throw new Error('failed');
          const data = await response.json();
          all.push(...(data.items || []));
          totalPages = data.totalPages || 1;
          page += 1;
        } while (page <= totalPages && page <= 40);
        if (!cancelled) setItems(all);
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [kind]);

  const known = items.some((item) => item.id === value);

  return (
    <select
      className={className}
      value={value || ''}
      disabled={disabled || loading}
      onChange={(e) => {
        const found = items.find((item) => item.id === e.target.value);
        onChange(found ? { id: found.id, code: String(found.code || ''), name: found.name || '' } : { id: '', code: '', name: '' });
      }}
    >
      <option value="">{loading ? 'Loading...' : failed ? 'Could not load the list' : emptyLabel}</option>
      {value && !known && !loading && <option value={value}>{currentLabel || value} (no longer active)</option>}
      {items.map((item) => (
        <option key={item.id} value={item.id}>{item.code} - {item.name}</option>
      ))}
    </select>
  );
};

export default PartySelect;
