import { useState } from 'react';
import { Check } from 'lucide-react';
import Popup from '../../components/popup';
import { STAGES, formatMoney } from './purchaseApi';

// The order's progress: Open > In Receipt > Received > Invoiced > Complete
export const Stepper = ({ status }) => {
  if (status === 'Cancelled') return <div className="pu-stepper"><span className="pu-step cancelled">Cancelled</span></div>;
  const current = STAGES.indexOf(status);
  return (
    <div className="pu-stepper" aria-label={`Order stage: ${status}`}>
      {STAGES.map((stage, index) => (
        <span key={stage} className={`pu-step ${index < current ? 'done' : index === current ? 'current' : ''}`}>
          {index < current && <Check size={13} />} {stage}
        </span>
      ))}
    </div>
  );
};

// A confirmation popup that needs a typed reason
export const ReasonPopup = ({ isOpen, title, message, confirmText, onClose, onConfirm, busy = false }) => {
  const [reason, setReason] = useState('');
  return (
    <Popup
      isOpen={isOpen}
      type="warning"
      title={title}
      message={message}
      confirmText={busy ? 'Working...' : confirmText}
      cancelText="Keep"
      onClose={() => { if (!busy) { setReason(''); onClose(); } }}
      onConfirm={() => { if (reason.trim() && !busy) { onConfirm(reason.trim()); setReason(''); } }}
    >
      <textarea className="pu-reason" rows={3} placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
    </Popup>
  );
};

// Read-only items table with the tax summary, shared by every purchase document
export const LinesTable = ({ lines, totals, taxType, columns = ['qty', 'price'] }) => (
  <>
    <div className="em-table-wrap">
      <table className="em-table">
        <thead>
          <tr>
            <th>#</th><th>Material</th><th>Cat ID</th><th className="bom-right">Quantity</th><th className="bom-right">Unit price</th>
            <th className="bom-right">GST %</th><th className="bom-right">Taxable (₹)</th><th className="bom-right">Total (₹)</th>
            {columns.includes('received') && <th className="bom-right">Received</th>}
            {columns.includes('invoiced') && <th className="bom-right">Invoiced</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => (
            <tr key={line.lineNo ?? index}>
              <td>{index + 1}</td>
              <td><strong>{line.materialCode}</strong> <span className="bom-muted-small">{line.materialName}</span></td>
              <td>{line.catNo || '-'}</td>
              <td className="bom-right">{line.quantity} {line.unit}</td>
              <td className="bom-right">{formatMoney(line.unitPrice)}</td>
              <td className="bom-right">{line.gstRate}</td>
              <td className="bom-right">{formatMoney(line.taxableAmount)}</td>
              <td className="bom-right">{formatMoney(line.lineTotal)}</td>
              {columns.includes('received') && <td className="bom-right">{line.receivedQty || 0}</td>}
              {columns.includes('invoiced') && <td className="bom-right">{line.invoicedQty || 0}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <TotalsBox totals={totals} taxType={taxType} />
  </>
);

export const TotalsBox = ({ totals, taxType }) => (
  <div className="pu-totals">
    <div><span>Taxable amount</span><strong>{formatMoney(totals.subtotal)}</strong></div>
    {taxType === 'INTER' ? (
      <div><span>IGST</span><strong>{formatMoney(totals.igst)}</strong></div>
    ) : (
      <>
        <div><span>CGST</span><strong>{formatMoney(totals.cgst)}</strong></div>
        <div><span>SGST</span><strong>{formatMoney(totals.sgst)}</strong></div>
      </>
    )}
    <div className="pu-grand"><span>Total after tax</span><strong>{formatMoney(totals.grandTotal)}</strong></div>
  </div>
);

export const History = ({ history = [] }) => (
  <details className="pu-history">
    <summary>History ({history.length})</summary>
    <ul>
      {[...history].reverse().map((entry, index) => (
        <li key={index}>{new Date(entry.at).toLocaleString('en-IN')} - {entry.by}: {entry.action}{entry.note ? ` (${entry.note})` : ''}</li>
      ))}
    </ul>
  </details>
);
