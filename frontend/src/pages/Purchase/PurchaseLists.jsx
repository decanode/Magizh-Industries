import DocList from './DocList';
import { formatMoney, formatDate, statusTone } from './purchaseApi';

const Status = ({ value, label }) => <span className={`em-status ${statusTone(value)}`}>{label || value}</span>;
const supplierOf = (item) => `${item.supplier?.code || ''} - ${item.supplier?.name || ''}`;

export const PurchaseOrderList = ({ isAdmin }) => (
  <DocList
    isAdmin={isAdmin}
    title="Purchase Orders"
    path="/orders"
    tabs={[
      { value: 'all', label: 'All' }, { value: 'Open', label: 'Open' }, { value: 'In Receipt', label: 'In receipt' },
      { value: 'Received', label: 'Received' }, { value: 'Invoiced', label: 'Invoiced' }, { value: 'Complete', label: 'Complete' }, { value: 'Cancelled', label: 'Cancelled' }
    ]}
    searchHint="Search by PO number or supplier..."
    newLabel="New purchase order"
    newPath="/purchase/orders/new"
    emptyText="No purchase orders found."
    rowPath={(item) => `/purchase/orders/${item.id}`}
    columns={[
      { label: 'PO No', className: 'em-code', render: (i) => i.poNumber },
      { label: 'Date', render: (i) => formatDate(i.orderDate) },
      { label: 'Supplier', render: supplierOf },
      { label: 'Items', render: (i) => i.lineCount },
      { label: 'Total (₹)', render: (i) => formatMoney(i.totals?.grandTotal) },
      { label: 'Status', render: (i) => <Status value={i.status} /> }
    ]}
  />
);

export const ReceiptList = ({ isAdmin }) => (
  <DocList
    isAdmin={isAdmin}
    title="Goods Receipts"
    path="/receipts"
    tabs={[{ value: 'all', label: 'All' }, { value: 'ToInvoice', label: 'To invoice' }, { value: 'Invoiced', label: 'Invoiced' }, { value: 'Cancelled', label: 'Cancelled' }]}
    searchHint="Search by receipt, PO, supplier challan or supplier..."
    emptyText="No goods receipts found. Receive goods from a purchase order."
    rowPath={(item) => `/purchase/receipts/${item.id}`}
    columns={[
      { label: 'Receipt No', className: 'em-code', render: (i) => i.grnNumber },
      { label: 'Received', render: (i) => formatDate(i.receivedDate) },
      { label: 'Supplier', render: supplierOf },
      { label: 'Supplier DC', render: (i) => i.supplierDcNumber },
      { label: 'PO No', render: (i) => i.poNumber },
      { label: 'Total (₹)', render: (i) => formatMoney(i.totals?.grandTotal) },
      { label: 'Status', render: (i) => (i.status === 'Cancelled' ? <Status value="Cancelled" /> : i.invoiceId ? <Status value="Posted" label="Invoiced" /> : <Status value="Created" label="To invoice" />) }
    ]}
  />
);

export const PurchaseInvoiceList = ({ isAdmin }) => (
  <DocList
    isAdmin={isAdmin}
    title="Purchase Invoices"
    path="/invoices"
    tabs={[
      { value: 'all', label: 'All' }, { value: 'ToAccount', label: 'To account' }, { value: 'Accounted', label: 'Accounted' },
      { value: 'Overdue', label: 'Overdue' }, { value: 'Cancelled', label: 'Cancelled' }
    ]}
    searchHint="Search by invoice, supplier invoice, PO or supplier..."
    emptyText="No purchase invoices found. Record an invoice from a goods receipt."
    rowPath={(item) => `/purchase/invoices/${item.id}`}
    columns={[
      { label: 'Invoice No', className: 'em-code', render: (i) => i.invoiceNumber },
      { label: 'Supplier invoice', render: (i) => `${i.supplierInvoiceNumber} (${formatDate(i.supplierInvoiceDate)})` },
      { label: 'Supplier', render: supplierOf },
      { label: 'PO No', render: (i) => i.poNumber },
      { label: 'Due', render: (i) => formatDate(i.dueDate) },
      { label: 'Total (₹)', render: (i) => formatMoney(i.totals?.grandTotal) },
      { label: 'Status', render: (i) => <Status value={i.status} label={i.overdue ? `Overdue ${i.daysOverdue}d` : i.status === 'Issued' ? 'To account' : i.status} /> }
    ]}
  />
);

export const AccountingList = ({ isAdmin }) => (
  <DocList
    isAdmin={isAdmin}
    title="Accounting Documents"
    path="/accounting"
    tabs={[{ value: 'all', label: 'All' }, { value: 'Posted', label: 'Posted' }, { value: 'Cancelled', label: 'Cancelled' }]}
    searchHint="Search by document, invoice, PO or supplier..."
    emptyText="No accounting documents yet. Post one from a purchase invoice."
    rowPath={(item) => `/purchase/accounting/${item.id}`}
    columns={[
      { label: 'Document No', className: 'em-code', render: (i) => i.adNumber },
      { label: 'Posting date', render: (i) => formatDate(i.postingDate) },
      { label: 'Supplier', render: supplierOf },
      { label: 'Invoice', render: (i) => i.invoiceNumber },
      { label: 'PO No', render: (i) => i.poNumber },
      { label: 'Amount (₹)', render: (i) => formatMoney(i.totals?.debit) },
      { label: 'Status', render: (i) => <Status value={i.status} /> }
    ]}
  />
);
