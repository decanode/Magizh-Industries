import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { BomShell, ErrorBox } from '../Bom/BomShell';
import { lendingApi, formatDate } from './lendingApi';

// Everything that is still lent out, by borrower, with overdue flags
const LendingOutstanding = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    lendingApi('/outstanding').then((data) => setRows(data.items)).catch((err) => setError(err.message)).finally(() => setLoading(false));
  }, []);

  const groups = [];
  rows.forEach((row) => {
    let group = groups.find((g) => g.name === `${row.party.code} - ${row.party.name}`);
    if (!group) { group = { name: `${row.party.code} - ${row.party.name}`, rows: [] }; groups.push(group); }
    group.rows.push(row);
  });

  return (
    <BomShell isAdmin={isAdmin} title="Outstanding Lent Items">
      <div className="em-toolbar">
        <button type="button" className="em-secondary-btn" onClick={() => navigate('/stock/lending')}><ArrowLeft size={18} /> Back to delivery notes</button>
      </div>
      <ErrorBox message={error} />
      {loading ? <p className="em-muted">Loading...</p> : groups.length === 0 ? <p className="em-muted">Nothing is lent out right now.</p> : groups.map((group) => (
        <section key={group.name} className="em-section">
          <h3>{group.name}</h3>
          <div className="em-table-wrap">
            <table className="em-table">
              <thead><tr><th>Material</th><th>Note</th><th>Lent on</th><th>Expected back</th><th className="bom-right">Lent</th><th className="bom-right">Still out</th></tr></thead>
              <tbody>
                {group.rows.map((row) => (
                  <tr key={`${row.noteId}-${row.materialCode}`} className="em-clickable" onClick={() => navigate(`/stock/lending/${row.noteId}`)}>
                    <td><strong>{row.materialCode}</strong> <span className="bom-muted-small">{row.materialName}</span></td>
                    <td className="em-code">{row.lnNumber}</td>
                    <td>{formatDate(row.issueDate)}</td>
                    <td>{formatDate(row.expectedReturnDate)} {row.overdue && <span className="em-status overdue">Overdue {row.daysOverdue}d</span>}</td>
                    <td className="bom-right">{row.lent} {row.unit}</td>
                    <td className="bom-right"><strong>{row.outstanding} {row.unit}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </BomShell>
  );
};

export default LendingOutstanding;
