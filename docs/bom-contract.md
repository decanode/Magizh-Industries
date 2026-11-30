# BOM contract (SYCD -> EC variant -> raw materials)

Single source of truth for Dev 1 (backend) and Dev 2 (frontend). If something here is wrong or missing, tell the Lead; do not invent a different shape.

## 1. Concepts
- **SYCD**: Schneider's product (e.g. `SYCD839`). Never stocked or assembled here. It only drives demand. Stored in `bom_products`, NOT in `Master_material`.
- **EC**: our finished good, an existing `Master_material` row with `materialFlow == 'FIN'`. Referenced everywhere by its `materialCode` (e.g. `50001`). The EC's display name is `materialName`.
- **EC variant**: one EC + one list of raw materials (level 3). Stored in `bom_variants`. **A variant is the unit of stock.** The same EC code can have several variants (EC28-V1, EC28-V2).
- **Raw material**: an existing `Master_material` row with `materialFlow == 'BOM'`. No variants. One shared stock pool.
- A SYCD BOM = list of `{ecCode, variantId, qtyPerUnit}`. Two SYCDs may point to the **same** variant (reuse = shared BOM + shared stock).

## 2. Collections (Firestore)
### `bom_variants` (doc id = `variantId`, e.g. `50002-V1`)
```
variantId   string   `${ecCode}-V${variantNo}`
ecCode      string   Master_material.materialCode (FIN)
variantNo   number   1,2,3... per ecCode, never reused
label       string   free text shown to users (e.g. "EC28 - Rev A"), required, unique per ecCode among active
status      'active' | 'archived'
lines       [{ lineId, materialCode, qtyPerUnit, unit, note }]   // raw materials, 1..n lines
signature   string   deterministic hash of sorted (materialCode, qtyPerUnit) pairs, used to find matching variants
createdAt, createdBy, updatedAt, updatedBy
```
Rules: every `materialCode` exists, is active, is `BOM` flow, is not `ecCode`; `qtyPerUnit` finite number > 0; no duplicate `materialCode` in one variant; at least 1 line. `unit` copied from the material master.

### `bom_products` (doc id = `sycdCode`, upper-case, e.g. `SYCD839`)
```
sycdCode    string   upper-case, /^[A-Z0-9][A-Z0-9._-]{1,29}$/
name        string
customer    string   default 'Schneider'
status      'active' | 'archived'
revision    number   starts at 1, +1 on every successful save
lines       [{ lineId, ecCode, variantId, qtyPerUnit }]   // qtyPerUnit = EC units needed per ONE SYCD
createdAt, createdBy, updatedAt, updatedBy
```
Rules: `variantId` must be an active variant whose `ecCode` equals the line's `ecCode`; an EC appears at most once per SYCD; `qtyPerUnit` > 0; at least 1 line to be `active`.

### `bom_product_revisions` (doc id = `${sycdCode}_r${revision}`)
Immutable snapshot of `bom_products` written in the same transaction as every save: `{ sycdCode, revision, name, lines, savedAt, savedBy }`.

### `Stock_Entry` (existing ledger) gets one optional field
`variantId: string` ('' or missing = untagged/legacy). Nothing else about the ledger changes.

### Sales order (existing `sales_orders`) gets
- order: `sycdCode: string` ('' or missing on old orders)
- each line: `variantId: string` ('' on old orders)

## 3. Stock rules (one helper, used everywhere)
Balance of EC `E` for variant `V` = sum of ledger rows (`Credit` +, `Debit` -) for `materialCode == E` and `variantId == V`, **plus** untagged rows (`variantId` '' or missing) **only if `V` is the single active variant of `E`**. If `E` has 2+ active variants, untagged stock is reported as `unassigned` and counts for no variant.
Raw materials: balance = sum of all ledger rows for that code (variantId ignored).
New stock entry for an EC: if `E` has 2+ active variants, `variantId` is **required** (400 `VARIANT_REQUIRED`); if exactly 1, it is tagged with it automatically; if 0, stored untagged.

## 4. Requirement calculation (pure function, `backend/utils/bomCalc.js`)
Input: product (lines), variants map, stock lookups, `units` (integer >= 1).
```
for each EC line:  required = units * qtyPerUnit
                   inStock  = variant balance
                   toMake   = max(0, required - inStock)
                   per raw line of the variant: rawRequired = toMake * qtyPerUnit(raw)
rawTotals: sum rawRequired per raw materialCode across all ECs of the SYCD (shared raws add up)
           inStock = raw balance, shortage = max(0, required - inStock)
canBuildUnits: largest integer N >= 0 such that for the plan "N units", every rawTotals shortage == 0
               (monotonic: find by binary search, cap search at 100000). Present as `canBuildUnits`.
```
Round quantities to 3 decimals. Never return NaN/negative numbers.

## 5. HTTP API (all admin-only; prefix `/api`)
Errors: `{ message, code?, details?, errors?: string[] }`. 400 validation, 404 not found, 409 conflict. Success bodies below.

### BOM (`/api/bom`, file `routes/bom.js`)
| Method + path | Body / query | Response |
|---|---|---|
| GET `/products?search=&status=` | | `{ items: [{ sycdCode, name, customer, status, revision, ecCount, updatedAt }] }` |
| POST `/products` | `{ sycdCode, name, customer?, lines:[{ecCode,variantId,qtyPerUnit}] }` | 201 `{ item }` (revision 1) |
| GET `/products/:sycdCode` | | `{ item }` lines enriched: `{lineId, ecCode, ecName, ecCatNo, variantId, variantLabel, qtyPerUnit, rawCount}` |
| PUT `/products/:sycdCode` | `{ name?, customer?, lines, expectedRevision }` | `{ item }`; 409 `STALE_REVISION` if `expectedRevision` != current |
| POST `/products/:sycdCode/archive` | | `{ item }` |
| GET `/products/:sycdCode/revisions` | | `{ items: [{revision, savedAt, savedBy}] }` |
| GET `/variants?ecCode=&status=` | | `{ items: [{variantId, ecCode, ecName, label, status, lineCount, usedBy:[sycdCode]}] }` |
| GET `/variants/:variantId` | | `{ item, usedBy:[{sycdCode,name}] }` (lines enriched with `materialName`) |
| POST `/variants` | `{ ecCode, label, lines:[{materialCode,qtyPerUnit,note?}] }` | 201 `{ item }` |
| PUT `/variants/:variantId` | `{ label?, lines, confirmSharedEdit? }` | `{ item }`; if `usedBy.length > 1` and not `confirmSharedEdit` -> 409 `SHARED_VARIANT` with `details:{usedBy}`. Editing recomputes `signature`. |
| POST `/variants/:variantId/clone` | `{ label }` | 201 `{ item }` (new variantNo, same lines) - the "make a new variant just for this SYCD" path |
| POST `/variants/:variantId/archive` | | `{ item }`; 409 `IN_USE` if used by an active product or has stock |
| POST `/variants/match` | `{ ecCode, lines:[{materialCode,qtyPerUnit}] }` | `{ items: [variant summaries with identical signature] }` |
| GET `/tracker/:sycdCode?units=N` | | tracker result (below) |
| POST `/tracker/summary` | `{ plans:[{sycdCode, units}] }` | `{ rawTotals:[{materialCode,materialName,unit,required,inStock,shortage,usedIn:[sycdCode]}] }` (raws consolidated across SYCDs; stock counted once) |
| GET `/upload/template` | | xlsx file download |
| POST `/upload/preview` | `{ fileName, fileBase64 }` | `{ valid:boolean, errors:[{row,message}], warnings:[...], plan:{ products:[...], variants:[...] } }` - saves nothing |
| POST `/upload/commit` | `{ plan }` (the plan from preview) | `{ created:{products,variants}, updated:{products,variants} }`. Re-validates everything server-side. All-or-nothing (one batch/transaction; if too large, fail before writing anything). |

Tracker result:
```
{ sycdCode, name, revision, units, canBuildUnits,
  summary: { ecRequired, ecInStock, ecToMake, rawShortLines },
  ecs: [{ ecCode, ecName, variantId, variantLabel, qtyPerUnit, required, inStock, toMake,
          raws: [{ materialCode, materialName, unit, qtyPerEc, required }] }],
  rawTotals: [{ materialCode, materialName, unit, required, inStock, shortage }] }
```

### Stock (`/api/stock`, existing routes file)
- POST `/entry` accepts optional `variantId` (rules in section 3).
- NEW GET `/variants/:materialCode` -> `{ materialCode, hasVariants, variants:[{variantId,label,balance}], unassigned }` (used by the stock entry screen).
- Existing balance/log responses keep working; log rows may include `variantId`.

### Sales orders (`/api/sales-orders`, existing)
- GET `/materials?sycdCode=SYCD839` -> `{ items: [{ id, materialCode, materialName, catNo, hsnCode, unit, unitPrice, cgst, sgst, igst, available, variantId, variantLabel, qtyPerSycd }] }` - ONLY ECs in that SYCD's active BOM; `available` = that variant's balance. Without `sycdCode` -> the old unfiltered list (kept for old orders).
- POST `/` (create): `sycdCode` **required** for new orders. Every line's `materialCode` must be in that SYCD's BOM; server sets `line.variantId` from the BOM (ignores any client value) and checks stock for that variant inside the transaction. Violations: 400 `VALIDATION` (message names the line).
- PUT `/:id` (update): if the order has a `sycdCode`, same rules and the `sycdCode` cannot change. Orders without `sycdCode` (old) behave exactly as before.
- Ledger Debit/Credit rows written by order create/update/cancel/close-balance carry the line's `variantId`, so reversals return stock to the same variant.
- Order responses (list/get) include `sycdCode`.

## 6. Frontend routes (Lead pre-wires these in `app.jsx`; files are Dev 2's)
| Path | Component file |
|---|---|
| `/bom` | `pages/Bom/BomList.jsx` (SYCD list + links to Upload and Tracker) |
| `/bom/products/new`, `/bom/products/:sycdCode` | `pages/Bom/BomEditor.jsx` |
| `/bom/variants/:variantId` | `pages/Bom/VariantEditor.jsx` |
| `/bom/upload` | `pages/Bom/BomUpload.jsx` |
| `/bom/tracker` | `pages/BomTracker/BomTracker.jsx` |

API helper: `pages/Bom/bomApi.js` (Dev 2), same style as `pages/Sales/salesApi.js` (token from `sessionStorage`, `/api` fallback).

## 7. Excel upload template (one sheet "BOM")
Header row, then one row per **raw material of an EC of a SYCD**:
`SYCD Code | SYCD Name | EC Code | EC Variant Label | EC Qty per SYCD | Raw Material Code | Raw Qty per EC`
- Rows sharing (SYCD Code, EC Code) must share the same `EC Variant Label` and `EC Qty per SYCD`.
- If the resulting raw list of an EC equals an existing active variant of that EC (same signature), the plan **reuses** it (warning "Reuses 50002-V1"); otherwise a new variant is planned with that label.
- Existing SYCD in the file -> planned as a new revision (replaces its lines). Preview shows what changes.
- Codes are `materialCode`s from the material master. Unknown/archived/wrong-flow codes are errors listed with the row number.
- Max 2000 data rows, file <= 4 MB.

## 8. Non-negotiables
- Validate on the server. Never trust ids/variantId/qty sent by the screen.
- Writes that touch stock or an order run in one Firestore transaction.
- Never delete a variant/product: archive. Archived variants cannot be picked for new lines.
- Old stock, orders, deliveries, invoices must keep working with no migration.
- Emulator only while developing. No commits, no pushes, no deploys.
