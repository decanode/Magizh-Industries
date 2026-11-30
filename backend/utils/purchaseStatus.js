// Where a purchase order stands, worked out from its lines. Cancelled is set explicitly and never derived.
//   Open -> In Receipt -> Received -> Invoiced -> Complete (accounting document posted for everything)
const EPSILON = 1e-9;

const derivePurchaseStatus = (lines) => {
  if (lines.length > 0 && lines.every((line) => (line.accountedQty || 0) >= line.quantity - EPSILON)) return 'Complete';
  if (lines.length > 0 && lines.every((line) => (line.invoicedQty || 0) >= line.quantity - EPSILON)) return 'Invoiced';
  if (lines.length > 0 && lines.every((line) => (line.receivedQty || 0) >= line.quantity - EPSILON)) return 'Received';
  if (lines.some((line) => (line.receivedQty || 0) > EPSILON)) return 'In Receipt';
  return 'Open';
};

module.exports = { derivePurchaseStatus };
