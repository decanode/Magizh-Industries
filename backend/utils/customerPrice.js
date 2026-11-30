// Pure rules for customer price records (customer + Final Material + customer's own part number + price + discount).
const { isRealDate, rangesOverlap } = require('./supplierPrice');

const round = (value, decimals) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const finalPriceOf = (price, discountPct) => round(Number(price) * (1 - Number(discountPct || 0) / 100), 4);

const validateCustomerPriceInput = (input = {}) => {
  const errors = [];
  const price = Number(input.price);
  if (input.price === '' || input.price === undefined || input.price === null || !Number.isFinite(price) || price < 0) {
    errors.push('Price must be a number, 0 or more');
  } else if (round(price, 4) !== price) {
    errors.push('Price can have at most 4 decimals');
  }
  const rawDiscount = input.discountPct === '' || input.discountPct === undefined || input.discountPct === null ? 0 : Number(input.discountPct);
  if (!Number.isFinite(rawDiscount) || rawDiscount < 0 || rawDiscount > 100) errors.push('Discount must be between 0 and 100');
  else if (round(rawDiscount, 2) !== rawDiscount) errors.push('Discount can have at most 2 decimals');
  const validFrom = String(input.validFrom ?? '').trim();
  const validTo = String(input.validTo ?? '').trim();
  if (!isRealDate(validFrom)) errors.push('Valid from must be a date');
  if (validTo && !isRealDate(validTo)) errors.push('Valid to must be a date');
  if (isRealDate(validFrom) && validTo && isRealDate(validTo) && validTo < validFrom) errors.push('Valid to cannot be before valid from');
  const customerMaterialNo = String(input.customerMaterialNo ?? '').trim();
  if (customerMaterialNo.length > 60) errors.push('Customer material number can be at most 60 characters');
  const discountPct = Number.isFinite(rawDiscount) ? rawDiscount : 0;
  return {
    errors,
    value: {
      price, discountPct, finalPrice: Number.isFinite(price) ? finalPriceOf(price, discountPct) : 0,
      validFrom, validTo, customerMaterialNo
    }
  };
};

// Only one active price per customer and Final Material on any date
const findCustomerConflicts = (candidate, others) => {
  const range = (r) => `${r.validFrom} to ${r.validTo || 'open'}`;
  return others
    .filter((o) => o.id !== candidate.id && o.active !== false && o.customerId === candidate.customerId && rangesOverlap(candidate, o))
    .map((o) => `This customer already has a price for this material valid ${range(o)}. Change the dates so they do not overlap.`);
};

module.exports = { round, finalPriceOf, validateCustomerPriceInput, findCustomerConflicts };
