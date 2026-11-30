// Pure rules for supplier price records (purchasing info records): validation, date overlap, status, best row.
// Dates are 'YYYY-MM-DD' strings, so they compare correctly as text. validTo '' = open ended.

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isRealDate = (text) => {
  if (!DATE.test(text)) return false;
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
};

const todayIso = () => new Date().toISOString().slice(0, 10);

// Returns { errors, value } - value is the cleaned record fields (not the supplier / material links)
const validatePriceInput = (input = {}) => {
  const errors = [];
  const price = Number(input.price);
  if (input.price === '' || input.price === undefined || input.price === null || !Number.isFinite(price) || price < 0) {
    errors.push('Price must be a number, 0 or more');
  } else if (Math.round(price * 10000) / 10000 !== price) {
    errors.push('Price can have at most 4 decimals');
  }
  const validFrom = String(input.validFrom ?? '').trim();
  const validTo = String(input.validTo ?? '').trim();
  if (!isRealDate(validFrom)) errors.push('Valid from must be a date');
  if (validTo && !isRealDate(validTo)) errors.push('Valid to must be a date');
  if (isRealDate(validFrom) && validTo && isRealDate(validTo) && validTo < validFrom) errors.push('Valid to cannot be before valid from');
  const supplierMaterialNo = String(input.supplierMaterialNo ?? '').trim();
  if (supplierMaterialNo.length > 60) errors.push('Supplier material number can be at most 60 characters');
  return {
    errors,
    value: { price, validFrom, validTo, supplierMaterialNo, preferred: Boolean(input.preferred) }
  };
};

const rangesOverlap = (a, b) =>
  a.validFrom <= (b.validTo || '9999-12-31') && b.validFrom <= (a.validTo || '9999-12-31');

// Clear messages for conflicts between `candidate` and the other ACTIVE records of the same material.
// others: [{ id, supplierId, supplierName, validFrom, validTo, preferred, active }]
const findConflicts = (candidate, others) => {
  const errors = [];
  const range = (r) => `${r.validFrom} to ${r.validTo || 'open'}`;
  others.filter((o) => o.id !== candidate.id && o.active !== false).forEach((o) => {
    if (!rangesOverlap(candidate, o)) return;
    if (o.supplierId === candidate.supplierId) {
      errors.push(`This supplier already has a price for this material valid ${range(o)}. Change the dates so they do not overlap.`);
    } else if (candidate.preferred && o.preferred) {
      errors.push(`${o.supplierName || 'Another supplier'} is already the preferred supplier for ${range(o)}. Un-mark it or change the dates.`);
    }
  });
  return errors;
};

const statusOf = (record, today = todayIso()) => {
  if (record.validFrom > today) return 'upcoming';
  if (record.validTo && record.validTo < today) return 'expired';
  return 'current';
};

// Days left on a record that has an end date (null when open ended)
const daysLeft = (record, today = todayIso()) => {
  if (!record.validTo) return null;
  return Math.round((new Date(`${record.validTo}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000);
};

// The price to buy at today for one material: the current preferred record, else (no preferred) the cheapest current one.
const currentBest = (records, today = todayIso()) => {
  const current = records.filter((r) => r.active !== false && statusOf(r, today) === 'current');
  const preferred = current.find((r) => r.preferred);
  if (preferred) return preferred;
  return current.slice().sort((a, b) => a.price - b.price)[0] || null;
};

module.exports = { isRealDate, validatePriceInput, rangesOverlap, findConflicts, statusOf, daysLeft, currentBest, todayIso };
