// Pure validation helpers for the BOM feature (no database access). Services load the master data and pass it in.
const crypto = require('crypto');

const SYCD_PATTERN = /^[A-Z0-9][A-Z0-9._-]{1,29}$/;
const MAX_LINES = 200;
const MAX_QTY = 1e9;

class BomError extends Error {
  constructor(code, message, details, errors) {
    super(message);
    this.code = code;
    this.details = details;
    this.errors = errors;
  }
}

const round3 = (value) => Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;

// A quantity: finite, > 0, at most 3 decimals. Returns an error string or null.
const checkQty = (value, label) => {
  if (value === '' || value === null || value === undefined || typeof value === 'boolean') return `${label} is required`;
  const number = Number(value);
  if (!Number.isFinite(number) || !(number > 0)) return `${label} must be a number greater than 0`;
  if (number > MAX_QTY) return `${label} is too large`;
  if (round3(number) !== number) return `${label} can have at most 3 decimals`;
  return null;
};

const normalizeSycdCode = (value) => String(value || '').trim().toUpperCase();

// Deterministic signature of a raw material list: order does not matter, quantities are rounded to 3 decimals.
const signatureOf = (lines) => {
  const pairs = (lines || [])
    .map((line) => [String(line.materialCode), round3(line.qtyPerUnit).toFixed(3)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return crypto.createHash('sha256').update(JSON.stringify(pairs)).digest('hex').slice(0, 32);
};

const newLineId = () => crypto.randomBytes(4).toString('hex');

const isActiveMaterial = (material) => Boolean(material) && material.status !== 'archived';

// materialsByCode: Map(materialCode -> master row). Returns { errors, lines } where lines are cleaned.
const validateVariantLines = (rawLines, ecCode, materialsByCode) => {
  const errors = [];
  const lines = [];
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    return { errors: ['A variant needs at least one raw material'], lines };
  }
  if (rawLines.length > MAX_LINES) return { errors: [`A variant can have at most ${MAX_LINES} raw materials`], lines };

  const seen = new Set();
  rawLines.forEach((raw, index) => {
    const label = `Raw material line ${index + 1}`;
    if (!raw || typeof raw !== 'object') { errors.push(`${label}: invalid line`); return; }
    const code = String(raw.materialCode ?? '').trim();
    if (!code) { errors.push(`${label}: material code is required`); return; }
    const material = materialsByCode.get(code);
    if (!material) errors.push(`${label}: material ${code} does not exist`);
    else if (!isActiveMaterial(material)) errors.push(`${label}: material ${code} is archived`);
    else if (material.materialFlow !== 'BOM') errors.push(`${label}: ${code} is not a raw material (BOM flow)`);
    if (code === String(ecCode)) errors.push(`${label}: an EC cannot contain itself`);
    if (seen.has(code)) errors.push(`${label}: ${code} is listed twice - combine it into one line`);
    seen.add(code);
    const qtyError = checkQty(raw.qtyPerUnit, `${label} quantity`);
    if (qtyError) errors.push(qtyError);

    if (material && !qtyError) {
      lines.push({
        lineId: String(raw.lineId || '') || newLineId(),
        materialCode: code,
        qtyPerUnit: Number(raw.qtyPerUnit),
        unit: material.unit || 'EA',
        note: String(raw.note || '').trim().slice(0, 200)
      });
    }
  });
  return { errors, lines };
};

const validateLabel = (label) => {
  const text = String(label || '').trim();
  if (!text) return { error: 'Variant label is required' };
  if (text.length > 80) return { error: 'Variant label can be at most 80 characters' };
  return { value: text };
};

// Returns an error string, or null when the code is an active finished good.
const validateEc = (ecCode, materialsByCode) => {
  const material = materialsByCode.get(String(ecCode || '').trim());
  if (!material) return `EC ${ecCode || ''} does not exist`.trim();
  if (!isActiveMaterial(material)) return `EC ${ecCode} is archived`;
  if (material.materialFlow !== 'FIN') return `${ecCode} is not a finished good (FIN flow)`;
  return null;
};

// variantsById: Map(variantId -> variant doc). Used by product validation.
const validateProductLines = (rawLines, materialsByCode, variantsById, { requireLine = true } = {}) => {
  const errors = [];
  const lines = [];
  if (!Array.isArray(rawLines) || (requireLine && rawLines.length === 0)) {
    return { errors: ['A SYCD needs at least one EC line'], lines };
  }
  if (rawLines.length > MAX_LINES) return { errors: [`A SYCD can have at most ${MAX_LINES} EC lines`], lines };

  const seenEc = new Set();
  rawLines.forEach((raw, index) => {
    const label = `EC line ${index + 1}`;
    if (!raw || typeof raw !== 'object') { errors.push(`${label}: invalid line`); return; }
    const ecCode = String(raw.ecCode ?? '').trim();
    const variantId = String(raw.variantId ?? '').trim();
    const ecError = validateEc(ecCode, materialsByCode);
    if (ecError) errors.push(`${label}: ${ecError}`);
    if (seenEc.has(ecCode)) errors.push(`${label}: EC ${ecCode} appears twice - an EC can be listed once per SYCD`);
    seenEc.add(ecCode);

    const variant = variantsById.get(variantId);
    if (!variantId) errors.push(`${label}: variant is required`);
    else if (!variant) errors.push(`${label}: variant ${variantId} does not exist`);
    else if (variant.status !== 'active') errors.push(`${label}: variant ${variantId} is archived`);
    else if (variant.ecCode !== ecCode) errors.push(`${label}: variant ${variantId} belongs to EC ${variant.ecCode}, not ${ecCode}`);

    const qtyError = checkQty(raw.qtyPerUnit, `${label} quantity`);
    if (qtyError) errors.push(qtyError);

    if (!ecError && variant && !qtyError) {
      lines.push({ lineId: String(raw.lineId || '') || newLineId(), ecCode, variantId, qtyPerUnit: Number(raw.qtyPerUnit) });
    }
  });
  return { errors, lines };
};

const validateProductHeader = ({ sycdCode, name, customer }, { requireCode = true } = {}) => {
  const errors = [];
  const out = {};
  if (requireCode) {
    out.sycdCode = normalizeSycdCode(sycdCode);
    if (!SYCD_PATTERN.test(out.sycdCode)) errors.push('SYCD code must be 2-30 characters: letters, digits, dot, dash or underscore');
  }
  if (name !== undefined || requireCode) {
    out.name = String(name ?? '').trim();
    if (!out.name) errors.push('SYCD name is required');
    else if (out.name.length > 120) errors.push('SYCD name can be at most 120 characters');
  }
  if (customer !== undefined || requireCode) {
    out.customer = String(customer ?? '').trim() || 'Schneider';
    if (out.customer.length > 80) errors.push('Customer can be at most 80 characters');
  }
  return { errors, value: out };
};

module.exports = {
  BomError, SYCD_PATTERN, MAX_LINES, round3, checkQty, normalizeSycdCode, signatureOf, newLineId, isActiveMaterial,
  validateVariantLines, validateLabel, validateEc, validateProductLines, validateProductHeader
};
