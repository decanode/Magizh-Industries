import { useNavigate } from 'react-router-dom';
import DocList from '../Purchase/DocList';
import { lendingApi, formatDate, noteState } from './lendingApi';

// Returnable delivery notes: what has been lent, and what is still out
const LendingList = ({ isAdmin }) => {
  const navigate = useNavigate();
  return (
    <DocList
      api={lendingApi}
      isAdmin={isAdmin}
      title="Lending Delivery Notes"
      path=""
      tabs={[
        { value: 'all', label: 'All' }, { value: 'Open', label: 'Open' }, { value: 'Overdue', label: 'Overdue' },
        { value: 'Closed', label: 'Closed' }, { value: 'Cancelled', label: 'Cancelled' }
      ]}
      searchHint="Search by note number or borrower..."
      newLabel="New delivery note"
      newPath="/stock/lending/new"
      extraActions={<button type="button" className="em-secondary-btn" onClick={() => navigate('/stock/lending/outstanding')}>Outstanding items</button>}
      emptyText="No lending delivery notes yet."
      rowPath={(item) => `/stock/lending/${item.id}`}
      columns={[
        { label: 'Note No', className: 'em-code', render: (i) => i.lnNumber },
        { label: 'Date', render: (i) => formatDate(i.issueDate) },
        { label: 'Borrower', render: (i) => `${i.party?.code || ''} - ${i.party?.name || ''}` },
        { label: 'Items', render: (i) => i.lineCount },
        { label: 'Still out', render: (i) => i.outstanding },
        { label: 'Expected back', render: (i) => formatDate(i.expectedReturnDate) },
        { label: 'Status', render: (i) => { const state = noteState(i); return <span className={`em-status ${state.tone}`}>{state.label}</span>; } }
      ]}
    />
  );
};

export default LendingList;
