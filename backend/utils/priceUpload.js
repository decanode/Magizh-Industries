// Excel upload of supplier prices and customer prices: templates, safe parsing and plan building. No database access
// here; the service passes in the parties, materials and existing records. kind = 'supplier' | 'customer'.
const XLSX = require('xlsx');
const { BomError } = require('./bomValidation');
const { decodeUpload } = require('./bomUpload');
const { validatePriceInput, findConflicts } = require('./supplierPrice');
const { validateCustomerPriceInput, findCustomerConflicts } = require('./customerPrice');

const MAX_ROWS = 2000;
const MAX_WRITES = 450;

const KINDS = {
  supplier: {
    sheet: 'Supplier prices',
    party: 'Supplier',
    material: 'raw material',
    flow: 'BOM',
    headers: ['Supplier No', 'Supplier Name', 'Material Code', 'Material Name', 'Supplier Part No', 'Price', 'Valid From', 'Valid To', 'Preferred (Y/N)'],
    example: [['60001', '', '10001', '', 'SP-100', 12.5, '2026-01-01', '', 'Y']]
  },
  customer: {
    sheet: 'Customer prices',
    party: 'Customer',
    material: 'Final Material',
    flow: 'FIN',
    headers: ['Customer No', 'Customer Name', 'Material Code', 'Material Name', 'Customer Part No', 'Price', 'Discount %', 'Valid From', 'Valid To'],
    example: [['50001', '', '50003', '', 'SE-4455', 480, 5, '2026-01-01', '']]
  }
};

const bad = (message) => new BomError('VALIDATION', message, undefined, [message]);
const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const key = (value) => norm(value).toLowerCase();
const cell = (value) => (value === null || value === undefined ? '' : String(value).trim());

const buildTemplate = (kind) => {
  const spec = KINDS[kind];
  if (!spec) throw bad('Unknown template');
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([spec.headers, ...spec.example]);
  sheet['!cols'] = spec.headers.map((h) => ({ wch: Math.max(16, h.length + 2) }));
  XLSX.utils.book_append_sheet(workbook, sheet, spec.sheet);
  const notes = [
    [`How to fill the ${spec.sheet} sheet`],
    ['One row per price. Keep the header row as it is and delete the example row.'],
    [`${spec.party}: give the ${spec.party} No (from the ${spec.party} Master) or the exact ${spec.party} Name. One of them is enough.`],
    [`Material: give the Material Code or the exact Material Name of an active ${spec.material}. One of them is enough.`],
    ['Dates: YYYY-MM-DD (or DD-MM-YYYY). Valid To may be blank (open ended).'],
    ['Price is per unit, 0 or more, up to 4 decimals.'],
    spec.flow === 'BOM'
      ? ['Preferred: Y marks this supplier as the preferred supplier of the raw material for those dates (only one at a time).']
      : ['Discount %: 0 to 100 (blank = 0). The final price is worked out for you.'],
    ['The same date rules as the screens apply: no overlapping dates for the same pair.' + (spec.flow === 'BOM' ? ' Different suppliers can overlap, but only one can be preferred.' : '')],
    ['Nothing is saved until you confirm after the preview. If any row has an error, nothing is saved at all.'],
    [`Limits: ${MAX_ROWS} data rows, 4 MB.`]
  ];
  const instructions = XLSX.utils.aoa_to_sheet(notes);
  instructions['!cols'] = [{ wch: 130 }];
  XLSX.utils.book_append_sheet(workbook, instructions, 'Instructions');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
};

// Excel date serial, Date, YYYY-MM-DD or DD-MM-YYYY / DD/MM/YYYY -> 'YYYY-MM-DD' (or the original text if unreadable)
const toIsoDate = (value) => {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') return new Date(Math.round((value - 25569) * 86400000)).toISOString().slice(0, 10);
  const text = String(value).trim();
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (match) return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  return text;
};

const parseRows = (buffer, kind) => {
  const spec = KINDS[kind];
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: MAX_ROWS + 50 });
  } catch {
    throw bad('The file could not be read as an Excel workbook');
  }
  const sheetName = workbook.SheetNames.includes(spec.sheet) ? spec.sheet : workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : null;
  if (!sheet) throw bad('The workbook has no sheets');
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true, blankrows: true });
  const header = (matrix[0] || []).map((v) => key(v));
  const index = Object.fromEntries(spec.headers.map((h) => [h, header.indexOf(h.toLowerCase())]));
  const partyNo = `${spec.party} No`;
  const partyName = `${spec.party} Name`;
  const partNo = spec.party === 'Supplier' ? 'Supplier Part No' : 'Customer Part No';
  const missing = ['Price', 'Valid From'].filter((h) => index[h] === -1);
  if (index[partyNo] === -1 && index[partyName] === -1) missing.push(`${partyNo} (or ${partyName})`);
  if (index['Material Code'] === -1 && index['Material Name'] === -1) missing.push('Material Code (or Material Name)');
  if (missing.length) throw bad(`Header row is missing: ${missing.join(', ')}. Use the template.`);

  const at = (cells, name) => (index[name] === -1 ? '' : cells[index[name]]);
  const rows = [];
  for (let i = 1; i < matrix.length; i += 1) {
    const cells = matrix[i] || [];
    if (Object.values(index).filter((c) => c !== -1).every((c) => cell(cells[c]) === '')) continue;
    rows.push({
      row: i + 1,
      partyNo: cell(at(cells, partyNo)),
      partyName: norm(at(cells, partyName)),
      materialCode: cell(at(cells, 'Material Code')),
      materialName: norm(at(cells, 'Material Name')),
      partNo: cell(at(cells, partNo)),
      price: typeof at(cells, 'Price') === 'number' ? at(cells, 'Price') : cell(at(cells, 'Price')),
      discountPct: typeof at(cells, 'Discount %') === 'number' ? at(cells, 'Discount %') : cell(at(cells, 'Discount %')),
      validFrom: toIsoDate(at(cells, 'Valid From')),
      validTo: toIsoDate(at(cells, 'Valid To')),
      preferred: /^(y|yes|true|1)$/i.test(cell(at(cells, 'Preferred (Y/N)')))
    });
  }
  if (rows.length === 0) throw bad('The sheet has no data rows');
  if (rows.length > MAX_ROWS) throw bad(`The sheet has more than ${MAX_ROWS} data rows`);
  return rows;
};

// ctx: { parties: [{id, code, name}], materials: Map code -> active material doc, existing: [records] }
// Returns { errors: [{row, message}], items: [{ row, doc }] } where doc is the record to write (without audit fields).
const buildPlan = (kind, rows, ctx) => {
  const spec = KINDS[kind];
  const errors = [];
  const items = [];
  const byNo = new Map(ctx.parties.map((p) => [String(p.code), p]));
  const byName = new Map();
  ctx.parties.forEach((p) => { const k = key(p.name); byName.set(k, byName.has(k) ? null : p); });
  const materialsByName = new Map();
  ctx.materials.forEach((m) => { if (m.materialFlow === spec.flow) { const k = key(m.materialName); materialsByName.set(k, materialsByName.has(k) ? null : m); } });
  const planned = [];

  rows.forEach((r) => {
    const rowErrors = [];
    let party = null;
    if (r.partyNo) party = byNo.get(r.partyNo) || null;
    else if (r.partyName) party = byName.get(key(r.partyName));
    if (!party) rowErrors.push(r.partyNo || r.partyName ? `${spec.party} "${r.partyNo || r.partyName}" was not found${!r.partyNo && byName.get(key(r.partyName)) === null ? ' (the name matches more than one; use the number)' : ''}` : `${spec.party} No or Name is required`);

    let material = null;
    if (r.materialCode) material = ctx.materials.get(r.materialCode) || null;
    else if (r.materialName) material = materialsByName.get(key(r.materialName));
    if (!material) rowErrors.push(r.materialCode || r.materialName ? `${spec.material} "${r.materialCode || r.materialName}" was not found among active materials` : 'Material Code or Name is required');
    else if (material.materialFlow !== spec.flow) rowErrors.push(`"${material.materialCode}" is not a ${spec.material}`);

    const checked = kind === 'supplier'
      ? validatePriceInput({ price: r.price, validFrom: r.validFrom, validTo: r.validTo, supplierMaterialNo: r.partNo, preferred: r.preferred })
      : validateCustomerPriceInput({ price: r.price, discountPct: r.discountPct, validFrom: r.validFrom, validTo: r.validTo, customerMaterialNo: r.partNo });
    rowErrors.push(...checked.errors);

    if (rowErrors.length === 0) {
      const base = kind === 'supplier'
        ? { supplierId: party.id, supplierNo: party.code, supplierName: party.name }
        : { customerId: party.id, customerNo: party.code, customerName: party.name };
      const doc = { ...base, materialCode: material.materialCode, ...checked.value, active: true };
      const candidate = { id: `new-${r.row}`, ...doc };
      const sameMaterial = [...ctx.existing, ...planned].filter((o) => o.materialCode === doc.materialCode);
      const conflicts = kind === 'supplier' ? findConflicts(candidate, sameMaterial) : findCustomerConflicts(candidate, sameMaterial);
      rowErrors.push(...conflicts);
      if (conflicts.length === 0) { planned.push(candidate); items.push({ row: r.row, doc }); }
    }
    rowErrors.forEach((message) => errors.push({ row: r.row, message }));
  });
  return { errors, items };
};

module.exports = { KINDS, MAX_WRITES, buildTemplate, decodeUpload, parseRows, buildPlan, toIsoDate };
