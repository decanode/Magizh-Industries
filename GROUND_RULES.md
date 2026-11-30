# Ground Rules – Magizh App

Plain rules for anyone (or any AI assistant) working on this project.

## 1. GitHub rules
- **Never push to GitHub until the owner says "yes, push".** This includes `main` and `development`.
- Merging and committing on the local machine is fine when asked. Pushing is not.
- Do not commit test users, passwords, keys or `.env` files.
- `backend/utils/seedTestUser.js` (dummy login) stays **uncommitted**.
- Before any merge: fetch, compare, and say what will change.

## 2. Firestore / live server rules
- **Never write to the live Firebase / Firestore project until the owner confirms.**
- Never change live users, passwords or settings.
- Local testing uses the **emulators only** (Firestore 8080, Auth 9099, project `demo-magizh`).
- Scripts that create data must refuse to run unless the emulator is set (see `seedTestUser.js`, `seedDummyData.js`).
- No deploys (`firebase deploy`, App Hosting) without confirmation.

## 3. Local testing login (emulator only)
- A dummy admin account exists only in the local emulator. Its user ID and password are **not** stored in Git.
- It is created by the local-only seed script `backend/utils/seedTestUser.js` (run it from `backend` with the emulator variables set).
- This login does not exist on the live server.

## 4. Working style
- Plan first, code only after the owner approves the plan.
- Explain in short, plain language.

## 5. Planned feature: Timesheet – single employee, whole month
**Problem:** The timesheet only shows one date for all employees. There is no way to edit one employee across a month.

**Idea:** Add a second view next to the existing "By day" view.
- **By day** (existing): pick a date, mark everyone.
- **By employee** (new): pick an employee and a month, see all days in one table.

**Screen design (By employee):**
- Top: tabs `By day | By employee`, employee dropdown, month picker, `Save month` button.
- Small summary strip: Present, Absent, Leave, Total OT hours.
- One row per calendar day: Date, Weekday, Status (Present / Absent / Leave), OT hours, Note.
- Sundays and holidays shaded.
- Quick buttons: "Mark all Present", "Copy first row down".
- Unsaved changes are highlighted; Save sends only changed days.

**Owner decisions:**
- Sundays and holidays are **greyed out** but the admin can still fill them in if needed.
- Months are **never locked**. If a payslip already exists for that month, show a **warning** before editing, then allow the change.

- Same holiday logic on both tabs (By day and By employee): greyed out, still editable.
- Holidays = every Sunday + a small admin-managed list (Holidays panel at the bottom of both tabs).

**Status:** Built locally (2026-11-17), tested on the emulator only. Not committed, not pushed. Waiting for the owner's review.

## 6. Planned feature: Material hierarchy (SYCD -> EC variant -> raw materials)
Owner decisions (2026-11-17):
- SYCD (Schneider's product) is **never assembled or stocked here**. It only drives demand. We deliver EC components.
- An **EC variant** (EC code + its list of level-3 materials, e.g. EC28-V1) is the unit of stock and of BOM.
- A SYCD's BOM lists its ECs, quantity of each, and the variant used. A matching EC variant can be **reused** from another SYCD (shared BOM and shared stock). A different EC28 gets its own variant and its own stock.
- Editing a variant used by several SYCDs must warn: change for all, or create a new variant.
- Raw materials have no variants (one shared stock pool).
- The SYCD quantity is **typed in manually** (sales orders are created after manufacturing).
- **Sales order has a "Parent SYCD" field.** After choosing it, only that SYCD's EC components with available stock can be picked. The variant comes from that SYCD's BOM, so no extra variant choice is needed.
- Upload: one Excel template with preview and validation before saving.
- Later: purchase orders from the shortage list, grouped by supplier.

### Team (minimal: 2 developer agents + lead)
| Who | Scope | Owns (only these) |
|---|---|---|
| Lead (Claude) | contract, shared wiring, integration, final check | `docs/bom-contract.md`, `app.jsx`, `Sidebar.jsx`, `backend/index.js` |
| Dev 1 - Backend | BOM variants and SYCD BOMs, validation, requirement calculation, Excel upload (preview + confirm), variant on stock ledger, Parent SYCD on sales order with filtered picker, emulator demo data | `services/Bom*.js`, `controllers/bom*.js`, `routes/bom.js`, `utils/bom*.js`, `stockEntryService.js`, `SalesOrderService.js`, `controllers/salesOrder.js`, `controllers/stockEntry.js` |
| Dev 2 - Frontend | BOM list/editor with reuse picker and edit warning, upload screen, BOM Stock Tracker, Parent SYCD field in sales order, variant choice in stock entry | `frontend/src/pages/Bom/*`, `frontend/src/pages/BomTracker/*`, `SalesOrderForm.jsx`, `Stock/EntryStock.jsx` |

### Quality bar: unbreakable, basic testing
- Every write is validated on the server (never trust the screen): unknown codes, qty above 0, no duplicate lines, no loops, a SYCD order line must belong to the chosen SYCD.
- Stock and order changes run in one transaction (no half-saved data). Uploads are all-or-nothing after the preview.
- Nothing is deleted when in use (variants, BOMs): archive instead. Edits to a shared variant need the warning confirmation.
- Existing stock, orders, deliveries and invoices must keep working unchanged.
- Testing is basic: a few focused tests on the calculation, validation and the sales order SYCD rule, plus one end-to-end emulator walkthrough. No regression suite.

### Rules for every developer
- Work only inside owned files. Shared files go through the Lead.
- Emulator only. No live Firebase, no commit, no push, no deploy.
- Follow `docs/bom-contract.md` exactly.

### Phases
0. Lead writes the contract and pre-wires shared files.
1. Dev 1 and Dev 2 build in parallel.
2. Lead integrates, runs the tests and the walkthrough, fixes gaps.
3. Summary to owner. Commit only when the owner says so.

**Status (2026-11-17):** Built locally and checked on the emulator only. Backend tests: 123 of 123 pass (run with `node --test --test-concurrency=1 test/*.test.js`; running files in parallel can clash on the shared order-number counter). Frontend builds. Not committed, not pushed. Demo data: `npm run seed:bom` in `backend` (emulator only, safe to run twice). Contract: `docs/bom-contract.md`.

**Update (2026-11-17): BOM Excel upload works by NAME.** 20-column template (SYCD, EC and raw material names; codes optional; full material master details for level-3 materials). Missing ECs (class F, minimal details) and missing raw materials are created automatically with new material numbers inside the same all-or-nothing save. Existing materials are matched by name and never overwritten. Backend tests: 128 of 128 pass (`--test-concurrency=1`).

**Update (2026-11-17): Master links.** Material Master (raw) can be linked to the Supplier Master (`supplierId`, `supplierNo` stored; name taken from the master). A Customer Material (SYCD) can be linked to the Customer Master (`customerId`, `customerNo`). Links are optional; old data is untouched. Backend tests: 130 of 130 pass.

**Update (2026-11-17): Supplier prices (steps 1 and 2 of the 3FS-style plan).** Collection `supplier_material_info` (supplier + raw material + price + validity + preferred). Server rules: no overlapping dates per supplier and material, one preferred supplier at a time, never deleted (deactivate). The preferred supplier syncs to the material's main supplier. BOM Tracker shows supplier, price, shortage cost and costs grouped by supplier. Screen: BOM > Supplier Prices. Customer prices, Relationships page and Excel upload are not built yet. Backend tests: 134 of 134 pass.

**Update (2026-11-17): Pricing complete (all 5 steps).** Customer prices (`customer_material_prices`: customer + Final Material + customer part no + price + discount + validity, no overlap), Relationships page (by supplier / customer / material, status chips, material cost and margin from the BOM and preferred supplier prices), Excel upload for supplier and customer prices (preview then confirm, all or nothing, one transaction). Screens under BOM: Supplier Prices, Customer Prices, Relationships, Upload Prices. Backend tests: 141 of 141 pass.

**Update (2026-11-17): Purchase flow (raw materials).** Purchase order -> goods receipt (supplier delivery challan, adds stock) -> purchase invoice (supplier invoice recorded) -> accounting document (journal entry) -> Complete. Only materials linked to the chosen supplier (a supplier price record, or the material master supplier) can be ordered. Collections: purchase_orders, purchase_receipts, purchase_invoices, accounting_documents. Numbers MI/PO-0122/26-27 (PO continues from 0122), GRN, PI, AD. Purchase order PDF matches the owner sample. Backend tests: 145 of 145 pass. To fine tune: account codes (AccountingService ACCOUNTS), payments, role access.

**Update (2026-11-18): Lending (returnable delivery notes).** One document, no order or invoice: MI/LN-0001/26-27. Issue takes raw material stock out (ledger Debit, refType Lending), returns can be partial and put stock back (Credit), a balance that will not come back is settled with a reason (no stock change), cancel only before any return. Outstanding view with overdue flags, PDF in the sample layout. Under Stock > Lending (admin). GST/e-way rules for returnable goods still to be confirmed with the accountant. Backend tests: 148 of 148 pass.
