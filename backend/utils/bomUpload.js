// BOM Excel upload: template, safe parsing and plan building (contract section 7, name-based version).
// No database access here: the service passes in the master data / variants / products it loaded.
//   level 1 = SYCD (bom_products), level 2 = EC (FIN material), level 3 = raw material (BOM material).
// Materials are matched by NAME (codes optional). Missing materials are planned for creation; their codes are
// assigned by the service inside the commit transaction.
const XLSX = require('xlsx');
const {
  BomError, SYCD_PATTERN, MAX_LINES, checkQty, signatureOf, isActiveMaterial, normalizeSycdCode
} = require('./bomValidation');

const HEADERS = [
  'SYCD Code', 'SYCD Name', 'EC Name', 'EC Code', 'EC Variant Label', 'EC Qty per SYCD',
  'Raw Material Name', 'Raw Material Code', 'Raw Qty per EC',
  'Class', 'Category', 'Cat No', 'HSN Code', 'Supplier Name', 'Supplier Code', 'CGST %', 'SGST %', 'IGST %', 'Cost per Item', 'Unit'
];
const LEGACY_HEADERS = ['SYCD Code', 'SYCD Name', 'EC Code', 'EC Variant Label', 'EC Qty per SYCD', 'Raw Material Code', 'Raw Qty per EC'];
const MAX_ROWS = 2000;
const MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_CUSTOMER = 'Schneider';
const EC_DEFAULTS = { class: 'F', category: 'Finished Goods', unit: 'EA' };
const MAX_GST = 28; // same ceiling as the Create Master screen

const bad = (message) => new BomError('VALIDATION', message, undefined, [message]);
const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const nameKey = (value) => norm(value).toLowerCase();

// --- template ---------------------------------------------------------------------------------------------

const buildTemplate = () => {
  const workbook = XLSX.utils.book_new();
  const bom = XLSX.utils.aoa_to_sheet([
    HEADERS,
    ['SYCD001', 'Example product', 'Existing EC name', '', 'EC example - Rev A', 2, 'Existing raw material name', '', 0.5, '', '', '', '', '', '', '', '', '', '', ''],
    ['SYCD001', 'Example product', 'Existing EC name', '', 'EC example - Rev A', 2, 'Brand new raw material', '', 4, 'B', 'Fasteners', 'CAT-100', '7318', 'Example Supplier', '102', 9, 9, '', 4.5, 'EA']
  ]);
  bom['!cols'] = HEADERS.map((header) => ({ wch: Math.max(14, header.length + 2) }));
  XLSX.utils.book_append_sheet(workbook, bom, 'BOM');

  const notes = XLSX.utils.aoa_to_sheet([
    ['How to fill the BOM sheet'],
    ['One row per raw material of an EC of a SYCD. Keep the header row exactly as it is. Delete the two example rows.'],
    ['Levels: SYCD (Schneider product, level 1) > EC (our finished good, level 2) > raw material (level 3).'],
    ['SYCD Code / SYCD Name: rows with the same SYCD Code form one BOM. A SYCD that already exists is saved as a new revision.'],
    ['EC Name / Raw Material Name: materials are matched by NAME (ignoring case and extra spaces) in the material master. The Code columns are optional;'],
    ['  if you give a code it must exist, be active, be of the right kind (EC = finished good, raw = raw material) and match the name if you also give one.'],
    ['  If several active materials share a name, fill the Code column (or Supplier Code for raw materials) so the right one is chosen.'],
    ['  A name that exists only as an archived material is an error: restore it in the Material master or use another name.'],
    ['EC Variant Label / EC Qty per SYCD: all rows of the same SYCD + EC must have the same label and EC Qty.'],
    ['If the raw list of an EC equals an existing active variant of that EC, that variant is reused (shared BOM and stock). Otherwise a new variant is created.'],
    ['Columns Class to Unit describe a raw material and are used ONLY when that raw material does not exist yet and must be created.'],
    ['  New raw material needs Class (A, B, C or D), Category and Unit (blank = EA). Cat No, HSN (digits, up to 8), Supplier Name, Supplier Code (up to 3 digits) are optional.'],
    ['  GST: CGST and SGST must be equal (give one and the other is copied), or give IGST only. Percentages 0 to 28. Cost per Item is a number, 0 or more.'],
    ['  If the raw material already exists, the existing one is used and these columns are ignored (a warning is shown if they differ). Master data is never overwritten.'],
    ['  Rows that describe the same new raw material (same name and supplier code) must carry identical details.'],
    ['A missing EC is created as a finished good: class F, category "Finished Goods", unit EA, all other details empty. Complete it later in the Material master.'],
    ['Material numbers for new materials are assigned automatically when you save (class A=1xxxx, B=2xxxx, C=3xxxx, D=4xxxx, F=5xxxx).'],
    ['Quantities must be greater than 0 with at most 3 decimals. Limits: 2000 data rows, 4 MB.'],
    ['Nothing is saved until you confirm after the preview. If any row has an error, nothing is saved at all (no materials either).'],
    ['The older 7-column layout (SYCD Code, SYCD Name, EC Code, EC Variant Label, EC Qty per SYCD, Raw Material Code, Raw Qty per EC) is still accepted; it works with codes only.']
  ]);
  notes['!cols'] = [{ wch: 140 }];
  XLSX.utils.book_append_sheet(workbook, notes, 'Instructions');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
};

// --- file parsing -----------------------------------------------------------------------------------------

// Base64 -> Buffer with size and type guards. Anything unreadable becomes a 400, never a stack trace.
const decodeUpload = ({ fileName, fileBase64 } = {}) => {
  if (typeof fileBase64 !== 'string' || !fileBase64) throw bad('No file received');
  if (!/\.xlsx$/i.test(String(fileName || ''))) throw bad('Upload an Excel .xlsx file (use the template)');
  const payload = fileBase64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (payload.length > Math.ceil((MAX_BYTES * 4) / 3) + 8) throw bad('File is larger than 4 MB');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) throw bad('The file content is not valid base64');
  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0) throw bad('The file is empty');
  if (buffer.length > MAX_BYTES) throw bad('File is larger than 4 MB');
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw bad('This is not a valid .xlsx file');
  return buffer;
};

const cellText = (value) => (value === null || value === undefined ? '' : String(value).trim());

// Returns rows: { row (Excel row number), sycdCode, sycdName, ecName, ecCode, label, ecQty, rawName, rawCode, rawQty, details }
const parseRows = (buffer) => {
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: MAX_ROWS + 50 });
  } catch (error) {
    throw bad('The file could not be read as an Excel workbook');
  }
  const sheetName = workbook.SheetNames.includes('BOM') ? 'BOM' : workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : null;
  if (!sheet) throw bad('The workbook has no sheets');

  let matrix;
  try {
    matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true, blankrows: true });
  } catch (error) {
    throw bad('The sheet could not be read');
  }
  const header = (matrix[0] || []).map((value) => norm(value).toLowerCase());
  const col = (name) => header.indexOf(name.toLowerCase());
  const index = Object.fromEntries(HEADERS.map((name) => [name, col(name)]));

  const required = ['SYCD Code', 'SYCD Name', 'EC Variant Label', 'EC Qty per SYCD', 'Raw Qty per EC'];
  const missing = required.filter((name) => index[name] === -1);
  if (index['EC Name'] === -1 && index['EC Code'] === -1) missing.push('EC Name (or EC Code)');
  if (index['Raw Material Name'] === -1 && index['Raw Material Code'] === -1) missing.push('Raw Material Name (or Raw Material Code)');
  if (missing.length) throw bad(`Header row is missing: ${missing.join(', ')}. Use the template.`);

  const at = (cells, name) => (index[name] === -1 ? '' : cells[index[name]]);
  const rows = [];
  for (let i = 1; i < matrix.length; i += 1) {
    const cells = matrix[i] || [];
    const used = Object.values(index).filter((c) => c !== -1);
    if (used.every((c) => cellText(cells[c]) === '')) continue;
    rows.push({
      row: i + 1,
      sycdCode: cellText(at(cells, 'SYCD Code')),
      sycdName: cellText(at(cells, 'SYCD Name')),
      ecName: norm(at(cells, 'EC Name')),
      ecCode: cellText(at(cells, 'EC Code')),
      label: cellText(at(cells, 'EC Variant Label')),
      ecQty: typeof at(cells, 'EC Qty per SYCD') === 'number' ? at(cells, 'EC Qty per SYCD') : cellText(at(cells, 'EC Qty per SYCD')),
      rawName: norm(at(cells, 'Raw Material Name')),
      rawCode: cellText(at(cells, 'Raw Material Code')),
      rawQty: typeof at(cells, 'Raw Qty per EC') === 'number' ? at(cells, 'Raw Qty per EC') : cellText(at(cells, 'Raw Qty per EC')),
      details: {
        class: cellText(at(cells, 'Class')),
        category: norm(at(cells, 'Category')),
        catNo: cellText(at(cells, 'Cat No')),
        hsnCode: cellText(at(cells, 'HSN Code')),
        supplierName: norm(at(cells, 'Supplier Name')),
        supplierCode: cellText(at(cells, 'Supplier Code')),
        cgst: cellText(at(cells, 'CGST %')),
        sgst: cellText(at(cells, 'SGST %')),
        igst: cellText(at(cells, 'IGST %')),
        costPerItem: cellText(at(cells, 'Cost per Item')),
        unit: cellText(at(cells, 'Unit'))
      }
    });
  }
  if (rows.length === 0) throw bad('The sheet has no data rows');
  if (rows.length > MAX_ROWS) throw bad(`The sheet has more than ${MAX_ROWS} data rows`);
  return rows;
};

// --- new raw material details -------------------------------------------------------------------------------

const DETAIL_KEYS = ['class', 'category', 'catNo', 'hsnCode', 'supplierName', 'supplierCode', 'cgst', 'sgst', 'igst', 'costPerItem', 'unit'];
const hasAnyDetail = (details) => DETAIL_KEYS.some((key) => norm(details?.[key]) !== '');

const parsePercent = (text, label, errors) => {
  if (text === '') return '';
  if (!/^\d+(\.\d+)?$/.test(text)) { errors.push(`${label} must be a number`); return ''; }
  const number = Number(text);
  if (number > MAX_GST) { errors.push(`${label} cannot be more than ${MAX_GST}`); return ''; }
  if (Math.round(number * 1000) / 1000 !== number) { errors.push(`${label} can have at most 3 decimals`); return ''; }
  return String(number);
};

// Validates the master fields of a raw material that has to be created. Returns { errors, value }.
const validateNewRaw = (details) => {
  const errors = [];
  const d = Object.fromEntries(DETAIL_KEYS.map((key) => [key, norm(details?.[key])]));
  const klass = d.class.toUpperCase();
  if (!klass) errors.push('Class is required to create a new raw material (A, B, C or D)');
  else if (!['A', 'B', 'C', 'D'].includes(klass)) errors.push(`Class "${d.class}" is invalid for a raw material (use A, B, C or D)`);
  if (!d.category) errors.push('Category is required to create a new raw material');
  else if (d.category.length > 60) errors.push('Category is longer than 60 characters');
  if (d.catNo.length > 50) errors.push('Cat No is longer than 50 characters');
  if (d.hsnCode && !/^\d{1,8}$/.test(d.hsnCode)) errors.push('HSN Code must be digits only, up to 8');
  if (d.supplierName.length > 100) errors.push('Supplier Name is longer than 100 characters');
  if (d.supplierCode && !/^\d{1,3}$/.test(d.supplierCode)) errors.push('Supplier Code must be up to 3 digits');

  let cgst = parsePercent(d.cgst, 'CGST %', errors);
  let sgst = parsePercent(d.sgst, 'SGST %', errors);
  const igst = parsePercent(d.igst, 'IGST %', errors);
  if (igst !== '' && (cgst !== '' || sgst !== '')) errors.push('Give either IGST, or CGST and SGST - not both');
  else if (cgst !== '' || sgst !== '') {
    if (cgst === '') cgst = sgst;
    if (sgst === '') sgst = cgst;
    if (Number(cgst) !== Number(sgst)) errors.push('CGST % and SGST % must be equal');
  }
  let cost = '';
  if (d.costPerItem !== '') {
    if (!/^\d+(\.\d+)?$/.test(d.costPerItem) || !Number.isFinite(Number(d.costPerItem))) errors.push('Cost per Item must be a number of 0 or more');
    else cost = String(Number(d.costPerItem));
  }
  const unit = (d.unit || 'EA').toUpperCase();
  if (!/^[A-Z0-9./]{1,10}$/.test(unit)) errors.push('Unit is invalid (letters/digits, up to 10, for example EA, KG, M)');

  return {
    errors,
    value: { class: klass, category: d.category, catNo: d.catNo, hsnCode: d.hsnCode, supplierName: d.supplierName, supplierCode: d.supplierCode, cgst, sgst, igst, costPerItem: cost, unit }
  };
};

const sameText = (a, b) => norm(a).toLowerCase() === norm(b).toLowerCase();
const sameNumber = (a, b) => (norm(a) === '' && norm(b) === '') || (norm(a) !== '' && norm(b) !== '' && Number(a) === Number(b));

// Which sheet details (only the ones filled in) differ from the stored master row?
const differsFromStored = (details, material) => {
  const text = (key) => norm(details[key]) !== '' && !sameText(details[key], material[key] || '');
  const num = (key) => norm(details[key]) !== '' && !sameNumber(details[key], material[key] ?? '');
  return text('class') || text('category') || text('catNo') || text('hsnCode') || text('supplierName') || text('supplierCode')
    || num('cgst') || num('sgst') || num('igst') || num('costPerItem') || text('unit');
};

// --- material resolution ----------------------------------------------------------------------------------

// ctx: { materials: Map(code -> master row), archivedCodes: Set, activeByName: Map(`${flow}|${nameKey}` -> [rows]),
//        archivedNames: Set(`${flow}|${nameKey}`), variantsByEc, products }
const resolveMaterial = (role, name, code, supplierCode, ctx) => {
  const flow = role === 'EC' ? 'FIN' : 'BOM';
  const label = role === 'EC' ? 'EC' : 'Raw material';
  if (code) {
    const material = ctx.materials.get(code);
    if (!material) return { error: ctx.archivedCodes.has(code) ? `${label} Code ${code} is an archived material` : `${label} Code ${code} does not exist in the material master` };
    if (!isActiveMaterial(material)) return { error: `${label} Code ${code} is archived` };
    if (material.materialFlow !== flow) return { error: role === 'EC' ? `Code ${code} is not a finished good (FIN flow)` : `Code ${code} is not a raw material (BOM flow)` };
    if (name && nameKey(name) !== nameKey(material.materialName)) return { error: `${label} Code ${code} is "${norm(material.materialName)}", not "${name}"` };
    return { existing: material };
  }
  if (!name) return { error: `${label} Name or ${label} Code is required` };
  if (name.length > 120) return { error: `${label} Name is longer than 120 characters` };
  const list = ctx.activeByName.get(`${flow}|${nameKey(name)}`) || [];
  if (list.length === 1) return { existing: list[0] };
  if (list.length > 1) {
    const narrowed = role === 'RAW' && supplierCode ? list.filter((m) => String(m.supplierCode || '') === supplierCode) : list;
    if (narrowed.length === 1) return { existing: narrowed[0] };
    return { error: `Several active materials are named "${name}" (${list.map((m) => m.materialCode).join(', ')}); fill the ${label} Code column to choose one` };
  }
  if (ctx.archivedNames.has(`${flow}|${nameKey(name)}`)) return { error: `"${name}" exists only as an archived material; restore it in the Material master or use another name` };
  return { create: true };
};

// --- plan -------------------------------------------------------------------------------------------------

// Returns { errors:[{row,message}], warnings:[{row?,message}], plan:{ products, variants, materials, matched } }. Pure.
const buildPlan = (rows, ctx) => {
  const errors = [];
  const warnings = [];
  const addError = (row, message) => errors.push({ row, message });
  const registry = new Map(); // key -> new material entry
  const matched = new Map(); // code -> { role, materialName, materialCode }
  const warnedDetails = new Set();
  const clean = [];

  const register = (role, name, supplierCode, row, details) => {
    // Same name = same new material, unless both rows state different supplier codes (then they are two materials)
    const base = `${role}|${nameKey(name)}`;
    const sc = role === 'RAW' ? supplierCode : '';
    let entry = [...registry.values()].find((e) => e.base === base && (sc === '' || e.supplierCode === '' || e.supplierCode === sc));
    if (!entry) {
      entry = { key: `${base}|${sc}|${registry.size}`, base, role, name: norm(name), supplierCode: sc, specs: [], rows: [], sycds: new Set(), ref: null };
      registry.set(entry.key, entry);
    }
    entry.specs.push({ row, details });
    return entry;
  };

  rows.forEach((r) => {
    const before = errors.length;
    const sycdCode = normalizeSycdCode(r.sycdCode);
    if (!SYCD_PATTERN.test(sycdCode)) addError(r.row, `SYCD Code "${r.sycdCode}" is invalid (2-30 characters: letters, digits, dot, dash, underscore)`);
    if (!r.sycdName) addError(r.row, 'SYCD Name is required');
    else if (r.sycdName.length > 120) addError(r.row, 'SYCD Name is longer than 120 characters');
    if (!r.label) addError(r.row, 'EC Variant Label is required');
    else if (r.label.length > 80) addError(r.row, 'EC Variant Label is longer than 80 characters');
    const ecQtyError = checkQty(r.ecQty, 'EC Qty per SYCD');
    if (ecQtyError) addError(r.row, ecQtyError);
    const rawQtyError = checkQty(r.rawQty, 'Raw Qty per EC');
    if (rawQtyError) addError(r.row, rawQtyError);

    const details = r.details || {};
    const ecRes = resolveMaterial('EC', r.ecName, r.ecCode, '', ctx);
    if (ecRes.error) addError(r.row, ecRes.error);
    const rawRes = resolveMaterial('RAW', r.rawName, r.rawCode, norm(details.supplierCode), ctx);
    if (rawRes.error) addError(r.row, rawRes.error);
    if (ecRes.existing && rawRes.existing && ecRes.existing.materialCode === rawRes.existing.materialCode) addError(r.row, 'A raw material cannot be the EC itself');

    let ecEntry = null;
    let rawEntry = null;
    if (ecRes.existing) matched.set(String(ecRes.existing.materialCode), { role: 'EC', materialName: norm(ecRes.existing.materialName), materialCode: String(ecRes.existing.materialCode) });
    else if (ecRes.create) ecEntry = register('EC', r.ecName, '', r.row, {});
    if (rawRes.existing) {
      const code = String(rawRes.existing.materialCode);
      matched.set(code, { role: 'RAW', materialName: norm(rawRes.existing.materialName), materialCode: code });
      if (hasAnyDetail(details) && !warnedDetails.has(code) && differsFromStored(details, rawRes.existing)) {
        warnedDetails.add(code);
        warnings.push({ row: r.row, message: `Using existing ${code} (${norm(rawRes.existing.materialName)}); sheet details ignored` });
      }
    } else if (rawRes.create) rawEntry = register('RAW', r.rawName, norm(details.supplierCode), r.row, details);

    if (ecEntry && rawEntry && ecEntry.key === rawEntry.key) addError(r.row, 'A raw material cannot be the EC itself');
    if (errors.length === before) {
      clean.push({ ...r, sycdCode, ecQty: Number(r.ecQty), rawQty: Number(r.rawQty), ecRes, rawRes, ecEntry, rawEntry });
    }
  });

  // Validate every new material once; rows describing the same one must agree
  let refCounter = 0;
  registry.forEach((entry) => {
    entry.ref = `m:${++refCounter}`;
    if (entry.role === 'EC') {
      entry.value = { class: EC_DEFAULTS.class, category: EC_DEFAULTS.category, catNo: '', hsnCode: '', supplierName: '', supplierCode: '', cgst: '', sgst: '', igst: '', costPerItem: '', unit: EC_DEFAULTS.unit };
      return;
    }
    const filled = entry.specs.filter((spec) => hasAnyDetail(spec.details));
    if (!filled.length) {
      validateNewRaw({}).errors.forEach((message) => addError(entry.specs[0].row, `New raw material "${entry.name}": ${message}`));
      entry.value = validateNewRaw({}).value;
      return;
    }
    const checked = filled.map((spec) => ({ spec, result: validateNewRaw(spec.details) }));
    checked.forEach(({ spec, result }) => result.errors.forEach((message) => addError(spec.row, `New raw material "${entry.name}": ${message}`)));
    const first = checked[0];
    entry.value = first.result.value;
    checked.slice(1).forEach(({ spec, result }) => {
      if (!result.errors.length && !first.result.errors.length && JSON.stringify(result.value) !== JSON.stringify(first.result.value)) {
        addError(spec.row, `Row ${spec.row} describes new raw material "${entry.name}" differently from row ${first.spec.row}; the details must be identical`);
      }
    });
  });

  // Group: SYCD -> EC -> raw rows
  const products = new Map();
  clean.forEach((r) => {
    const ecIdent = r.ecRes.existing ? String(r.ecRes.existing.materialCode) : r.ecEntry.ref;
    const rawIdent = r.rawRes.existing ? String(r.rawRes.existing.materialCode) : r.rawEntry.ref;
    [r.ecEntry, r.rawEntry].forEach((entry) => {
      if (!entry) return;
      if (!entry.rows.includes(r.row)) entry.rows.push(r.row);
      entry.sycds.add(r.sycdCode);
    });
    let product = products.get(r.sycdCode);
    if (!product) {
      product = { sycdCode: r.sycdCode, name: r.sycdName, firstRow: r.row, ecs: new Map() };
      products.set(r.sycdCode, product);
    } else if (product.name !== r.sycdName) {
      addError(r.row, `SYCD ${r.sycdCode} has two different names ("${product.name}" and "${r.sycdName}")`);
    }
    const ecName = r.ecRes.existing ? norm(r.ecRes.existing.materialName) : r.ecEntry.name;
    let ec = product.ecs.get(ecIdent);
    if (!ec) {
      ec = { ident: ecIdent, existing: r.ecRes.existing || null, name: ecName, label: r.label, qtyPerUnit: r.ecQty, firstRow: r.row, raws: [], idents: new Set() };
      product.ecs.set(ecIdent, ec);
    } else {
      if (ec.label !== r.label) addError(r.row, `EC ${ecName} in ${r.sycdCode} has two different variant labels ("${ec.label}" and "${r.label}")`);
      if (ec.qtyPerUnit !== r.ecQty) addError(r.row, `EC ${ecName} in ${r.sycdCode} has two different EC quantities (${ec.qtyPerUnit} and ${r.ecQty})`);
    }
    const rawName = r.rawRes.existing ? norm(r.rawRes.existing.materialName) : r.rawEntry.name;
    if (ec.idents.has(rawIdent)) addError(r.row, `Raw material ${rawName} is listed twice for EC ${ecName} in ${r.sycdCode}`);
    ec.idents.add(rawIdent);
    ec.raws.push({
      ident: rawIdent,
      materialCode: r.rawRes.existing ? rawIdent : null,
      materialRef: r.rawRes.existing ? null : rawIdent,
      materialName: rawName,
      qtyPerUnit: r.rawQty,
      unit: r.rawRes.existing ? r.rawRes.existing.unit || 'EA' : r.rawEntry.value.unit
    });
  });

  const plannedVariants = new Map(); // `${ecIdent}|${signature}` -> variant
  const labelOwner = new Map(); // `${ecIdent}|${label lower}` -> signature
  const planProducts = [];

  products.forEach((product) => {
    const existing = ctx.products.get(product.sycdCode);
    if (existing && existing.status !== 'active') addError(product.firstRow, `SYCD ${product.sycdCode} is archived and cannot be changed by upload`);
    if (product.ecs.size > MAX_LINES) addError(product.firstRow, `SYCD ${product.sycdCode} has more than ${MAX_LINES} ECs`);

    const lines = [];
    product.ecs.forEach((ec) => {
      if (ec.raws.length > MAX_LINES) addError(ec.firstRow, `EC ${ec.name} in ${product.sycdCode} has more than ${MAX_LINES} raw materials`);
      const signature = signatureOf(ec.raws.map((raw) => ({ materialCode: raw.ident, qtyPerUnit: raw.qtyPerUnit })));
      const ecCode = ec.existing ? ec.ident : null;
      const reused = ecCode
        ? (ctx.variantsByEc.get(ecCode) || []).filter((variant) => variant.signature === signature).sort((a, b) => a.variantNo - b.variantNo)[0]
        : null;

      const line = { ecCode, ecRef: ecCode ? null : ec.ident, ecName: ec.name, label: ec.label, qtyPerUnit: ec.qtyPerUnit, rawCount: ec.raws.length, variantId: null, newVariantRef: null, reuse: false };
      if (reused) {
        line.variantId = reused.variantId;
        line.label = reused.label;
        line.reuse = true;
        warnings.push({ row: ec.firstRow, message: `Reuses ${reused.variantId} (${reused.label}) for EC ${ec.name} in ${product.sycdCode}${reused.label !== ec.label ? `; the file label "${ec.label}" is ignored` : ''}` });
      } else {
        const key = `${ec.ident}|${signature}`;
        let planned = plannedVariants.get(key);
        if (!planned) {
          const labelKey = `${ec.ident}|${ec.label.toLowerCase()}`;
          const takenByExisting = ecCode && (ctx.variantsByEc.get(ecCode) || []).some((variant) => String(variant.label).trim().toLowerCase() === ec.label.toLowerCase());
          if (takenByExisting || (labelOwner.has(labelKey) && labelOwner.get(labelKey) !== signature)) {
            addError(ec.firstRow, `Variant label "${ec.label}" is already used by a different variant of EC ${ec.name}; use a different label`);
          }
          labelOwner.set(labelKey, signature);
          planned = {
            ref: `new:${plannedVariants.size + 1}`,
            action: 'create',
            ecCode,
            ecRef: ecCode ? null : ec.ident,
            ecName: ec.name,
            label: ec.label,
            signature,
            lines: ec.raws.map((raw) => ({ materialCode: raw.materialCode, materialRef: raw.materialRef, materialName: raw.materialName, qtyPerUnit: raw.qtyPerUnit, unit: raw.unit }))
          };
          plannedVariants.set(key, planned);
          warnings.push({ row: ec.firstRow, message: `New variant "${ec.label}" will be created for EC ${ec.name}` });
        }
        line.newVariantRef = planned.ref;
      }
      lines.push(line);
    });

    const planProduct = { sycdCode: product.sycdCode, name: product.name, customer: existing?.customer || DEFAULT_CUSTOMER, action: existing ? 'update' : 'create', lines };
    if (existing) {
      planProduct.currentRevision = existing.revision;
      const oldByEc = new Map((existing.lines || []).map((line) => [line.ecCode, line]));
      lines.forEach((line) => {
        const old = line.ecCode ? oldByEc.get(line.ecCode) : null;
        line.change = !old ? 'added' : old.qtyPerUnit !== line.qtyPerUnit || (line.variantId && old.variantId !== line.variantId) || line.newVariantRef ? 'changed' : 'same';
      });
      const keptCodes = new Set([...product.ecs.values()].filter((ec) => ec.existing).map((ec) => ec.ident));
      planProduct.removedEcCodes = [...oldByEc.keys()].filter((code) => !keptCodes.has(code));
      warnings.push({ row: product.firstRow, message: `SYCD ${product.sycdCode} already exists: it will be saved as revision ${existing.revision + 1} (${planProduct.removedEcCodes.length} EC line(s) removed)` });
    }
    planProducts.push(planProduct);
  });

  const planMaterials = [...registry.values()].map((entry) => {
    if (entry.role === 'EC') warnings.push({ row: entry.rows[0] || entry.specs[0].row, message: `EC ${entry.name} will be created with minimal details; complete it in the Material master` });
    else warnings.push({ row: entry.rows[0] || entry.specs[0].row, message: `New raw material "${entry.name}" will be created (material number assigned on save)` });
    return {
      ref: entry.ref,
      role: entry.role,
      action: 'create',
      materialName: entry.name,
      materialFlow: entry.role === 'EC' ? 'FIN' : 'BOM',
      ...entry.value,
      supplierCode: entry.role === 'RAW' ? entry.value.supplierCode : '',
      usedIn: entry.rows.length,
      usedBySycd: [...entry.sycds].sort(),
      codeAssignment: 'on save'
    };
  });

  errors.sort((a, b) => a.row - b.row);
  return {
    errors,
    warnings,
    plan: errors.length
      ? { products: [], variants: [], materials: [], matched: [] }
      : { products: planProducts, variants: [...plannedVariants.values()], materials: planMaterials, matched: [...matched.values()] }
  };
};

module.exports = {
  HEADERS, LEGACY_HEADERS, MAX_ROWS, MAX_BYTES, EC_DEFAULTS, buildTemplate, decodeUpload, parseRows, buildPlan, validateNewRaw, norm, nameKey
};
