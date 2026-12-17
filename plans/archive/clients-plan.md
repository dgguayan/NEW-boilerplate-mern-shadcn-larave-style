# Clients Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full client-management module at `/clients` (directory, profile, contacts, deals pipeline,
invoices and payments, timeline, tasks, files, custom fields, health, import, merge) plus
`npm run seed:clients` sample data that shows every feature.

**Architecture:** New `clients` backend module laid out like Messaging/Documents — models,
`validators/clients.validators.js`, `controllers/clients.controller.js`, `routes/clients.routes.js`,
services under `services/clients/` — with optional `clientId` links on Project, DocItem and
CalendarEvent. Frontend pages built like Teams/Documents: PageHeader, views row, shared DataTable,
shared dialogs, tabs for the profile.

**Tech Stack:** Express 4, Mongoose, Joi, node:test; React 18, react-router 6, shadcn/radix, TanStack
Table (shared DataTable), dnd-kit (board), recharts (overview), luxon, sonner; vitest for pure helpers.

**Spec:** `plans/pending/clients.md`

## Global Constraints
- Every query is scoped by `tenantId`; another workspace's ids return 404.
- No MongoDB transactions: every write must work on a standalone server (dev DB is standalone).
- Malformed `:id`-style params → 404 via `router.param` (as `messages.routes.js`); body validation via
  the shared `middlewares/validate.middleware.js` (422 `{ errors }`); query validation 422 the same way.
- Responses through `utils/apiResponse.js` (`success`, `created`); errors thrown with
  `Object.assign(new Error(msg), { status })` and handled by the error middleware.
- Role `user` never receives deal values, invoices, payments, lifetime value or outstanding — stripped
  on the server, tabs hidden on the client.
- Create client: manager+. Edit/trash client, deals, invoices: admin/superadmin or the client's owner.
  Timeline entries and tasks: anyone who can see the client; edit/delete own, admins and owner any.
  Custom fields, merge, purge: admins only.
- Invoice: only `draft` editable; payments ≤ balance; `paid` and `void` final; numbers `INV-YYYY-0001`
  per workspace, never reused.
- Trash keeps clients 30 days, then purged.
- Audit every change: `audit(req, { action: 'client.<verb>', category: 'client', target: { type, id, label }, summary })`.
- Tests use their own database suffix `_clients_test`; never touch the default MONGO_URI database.
- UI copy follows the app's tone: sentence case, curly quotes “ ” around names, "can’t" with ’.

## Review Focus
- Two people edit the same client at once → last write wins is acceptable, but an invoice payment
  racing a void must not leave a voided invoice with a new payment (update with a status condition).
- CSV import with a BOM, quoted commas, blank lines and 1,000 rows → parses, reports per-row errors,
  imports the valid rows only (test in Task 5 and frontend Task 11).
- Deleting (trashing) a client that has projects/invoices → projects keep their client name and lose
  nothing; invoices stay readable from `/clients/invoices` with the client marked trashed (Task 2 test).
- Currency: invoice totals with tax rates like 7.25% and quantities 0.5 → rounded to cents per line,
  totals add up exactly (Task 1 test).
- Merging A into B where both have a primary contact and overlapping tags → one primary (B's), tags
  unioned, A's projects/docs/events relinked, A gone (Task 5 test).

---

## File map
Backend (create): `models/Client.model.js` (Client, ClientContact, ClientDeal, ClientInvoice,
ClientActivity, ClientTask, ClientField, ClientPref, ClientView, ClientCounter — one file, like
`Team.model.js`), `services/clients/money.js`, `services/clients/health.js`,
`services/clients/access.js`, `services/clients/directory.js`, `services/clients/people.js`
(contacts, timeline, tasks), `services/clients/sales.js` (deals, invoices), `services/clients/admin.js`
(custom fields, import, merge), `services/clients/jobs.js`, `validators/clients.validators.js`,
`controllers/clients.controller.js`, `routes/clients.routes.js`, `scripts/seed-clients.js`,
`tests/clients.unit.test.js`, `tests/clients.api.test.js`, `tests/clients.seed.test.js`.
Backend (modify): `app.js`, `server.js`, `package.json`, `models/Project.model.js`,
`models/DocItem.model.js`, `models/CalendarEvent.model.js`, `models/Notification.model.js`,
`models/AuditLog.model.js`, `config/permissions.js`, project/documents/calendar services+validators.
Frontend (create): `api/clients.api.js`, `pages/Clients.jsx` (directory + profile router like
Teams.jsx), `pages/ClientPipeline.jsx`, `pages/ClientInvoices.jsx`, `components/clients/*`.
Frontend (modify): `App.jsx`, `site-header.jsx`, `app-sidebar.jsx` (none needed — link exists),
Projects form, Calendar `EventFormSheet.jsx`, Documents `DetailsSheet.jsx`.

---

### Task 1: Models and money/health calculations

**Files:** Create `backend/models/Client.model.js`, `backend/services/clients/money.js`,
`backend/services/clients/health.js`; Test `backend/tests/clients.unit.test.js`.

**Interfaces — Produces:**
- Models exported by name: `Client, ClientContact, ClientDeal, ClientInvoice, ClientActivity,
  ClientTask, ClientField, ClientPref, ClientView, ClientCounter`, and `clientModels` (array).
  Fields exactly as the spec's Data section. `Client` index `{ tenantId, nameKey }` unique where
  `deletedAt: null` (`nameKey` = trimmed, lower-cased, inner spaces collapsed).
- `invoiceTotals(invoice) → { subtotal, tax, discount, total, paid, balance, state }` (numbers in
  currency units, each line rounded to cents; `state` ∈ `draft|sent|partly_paid|overdue|paid|void`,
  overdue = sent/partly paid with balance > 0 and dueDate < now).
- `DEAL_STAGES` (ordered), `STAGE_PROBABILITY = { lead: 10, qualified: 25, proposal: 50,
  negotiation: 75, won: 100, lost: 0 }`.
- `healthScore({ daysSinceContact, overdueAmount, outstandingAmount, projectsOnTrack, projectsLate,
  openDeals, sentiment }) → { score, band, factors: [{ key, label, points, max }] }`; weights:
  contact 30 (full ≤ 14 days, 0 at ≥ 90), invoices 25 (0 if any overdue > 30% of outstanding),
  projects 20, pipeline 10 (any open deal), sentiment 15 (happy 15, neutral 8, at_risk 0); bands
  `healthy` ≥ 70, `attention` 40–69, `at_risk` < 40.

- [ ] Step 1: Write failing tests: `invoiceTotals` for items `[{ quantity: 0.5, unitPrice: 199.99,
  taxRate: 7.25 }, { quantity: 3, unitPrice: 10, taxRate: 0 }]`, discount 5 → line 1 = 100.00 (99.995
  rounded half-up with `Math.round((x + Number.EPSILON) * 100) / 100`), subtotal 130.00, tax 7.25,
  total 132.25; partly paid (paid 50 → balance 82.25, `partly_paid`) and overdue with a fixed `now`;
  `healthScore` returns `healthy` for recent contact + no overdue + happy, `at_risk` for 120 days +
  overdue + at_risk, and factor points sum to score.
- [ ] Step 2: `node --test tests/clients.unit.test.js` → FAIL (module not found).
- [ ] Step 3: Implement models and the two pure modules (`now` injectable).
- [ ] Step 4: Run → PASS.
- [ ] Step 5: Commit "Clients (backend): models, invoice totals and health score".

### Task 2: Directory, profile, prefs, saved views, trash, access

**Files:** Create `services/clients/access.js`, `services/clients/directory.js`,
`validators/clients.validators.js`, `controllers/clients.controller.js`, `routes/clients.routes.js`;
Modify `app.js` (mount `/api/clients`), `models/AuditLog.model.js` (add `client`),
`config/permissions.js` (a Clients group: view all, create manager+, edit `own` for manager, admins
all, financials none for user, fields/merge admins); Test `tests/clients.api.test.js`.

**Interfaces — Produces:**
- `access.js`: `loadClient(user, id, { trashed = false }) → client` (404 otherwise),
  `canEdit(user, client) → bool`, `seesMoney(user) → bool`, `stripMoney(user, obj)`.
- Endpoints: `GET /clients?trash=` → `{ items, counts: { total, active, lead, atRisk }, outstanding?,
  canCreate }` (items carry `ownerName, teamName, health, lifetimeValue?, outstanding?, starred,
  pinned, tags`); `POST /clients` (201 `{ client, duplicates }` — 409 with `details.duplicates` when
  name/website-domain matches unless `force: true`); `GET /clients/:id` → `{ client, metrics,
  health, canEdit, seesMoney }`; `PATCH /clients/:id`; `POST /clients/:id/trash`, `/restore`,
  `DELETE /clients/:id` (purge, admin); `PATCH /clients/:id/prefs { starred?, pinned? }`;
  `GET|POST /clients/views`, `DELETE /clients/views/:viewId`; `POST /clients/bulk { ids, ownerId?,
  status?, addTag?, trash? }` → `{ updated, skipped }`.
- Owner change notifies the new owner (`client_owner`, link `/clients/:id`).

- [ ] Step 1: Failing API tests (pattern of `teams.api.test.js`: workspace + Alice manager, Bob user,
  Admin, Outsider in another tenant): Bob POST → 403; Alice creates; duplicate name → 409 with
  duplicates, `force` → 201; Outsider GET → 404; `GET /clients/not-an-id` → 404; Bob's list has no
  `lifetimeValue`; Bob PATCH → 403; Alice trash → hidden from list, shown with `trash=true`; trashed
  client's project keeps `client` text; admin purge; prefs round-trip; bulk skips what Bob can’t edit.
- [ ] Step 2: Run → FAIL. Step 3: Implement. Step 4: Run → PASS.
- [ ] Step 5: Commit "Clients (backend): directory, profile, trash and access".

### Task 3: Contacts, timeline, tasks

**Files:** Create `services/clients/people.js`; Modify validators, controller, routes,
`models/Notification.model.js` (types `client_owner`, `client_mention`, `client_task`,
`client_task_due`, `client_invoice_overdue`); Test `tests/clients.api.test.js`.

**Interfaces — Produces:** `GET|POST /clients/:id/contacts`, `PATCH|DELETE /clients/:id/contacts/:itemId`
(setting `isPrimary` unsets the others); `GET /clients/:id/activity?page&kind` (pinned first),
`POST|PATCH|DELETE /clients/:id/activity/:itemId`; `GET|POST /clients/:id/tasks?status=open|done`,
`PATCH|DELETE /clients/:id/tasks/:itemId`; `GET /clients/tasks/mine`. Creating a `call|email|meeting`
entry sets `client.lastContactAt = max(existing, occurredAt)`. Mentions → `client_mention`;
assigning someone else a task → `client_task`. System entries via
`addSystemActivity(client, actor, body)` (exported for Tasks 4–5).

- [ ] Step 1: Failing tests: second primary unsets the first; Bob adds a note and can edit it, can’t
  edit Alice’s; a mention notifies Cara; a call 3 days ago updates lastContactAt, an older one
  doesn’t; task assign notifies.
- [ ] Steps 2–4: run fail → implement → pass. Step 5: Commit "Clients (backend): contacts, timeline and tasks".

### Task 4: Deals and invoices

**Files:** Create `services/clients/sales.js`; Modify validators, controller, routes; Test api test.

**Interfaces — Produces:** `GET /clients/deals?ownerId&stage` (board: `{ stages: [{ stage, deals,
total, weighted }] }`), `GET|POST /clients/:id/deals`, `PATCH /clients/deals/:dealId` (stage, order,
fields; won/lost sets `closedAt`, lost requires `lostReason`; system activity on won/lost),
`DELETE /clients/deals/:dealId`; `GET /clients/invoices?status&clientId` (`{ items, totals:
{ outstanding, overdue, paidThisYear } }`), `GET|POST /clients/:id/invoices`,
`GET|PATCH|DELETE /clients/invoices/:invoiceId` (PATCH/DELETE drafts only → else 409),
`POST /clients/invoices/:invoiceId/send|void`, `POST /clients/invoices/:invoiceId/payments
{ amount, paidAt, method, reference }` (atomic `findOneAndUpdate` conditioned on status not void;
over balance → 422; reaching 0 balance sets `paid`). Number from `ClientCounter`
`findOneAndUpdate({ tenantId, year }, { $inc: { seq: 1 } }, { upsert: true, new: true })`.
All return 403 for role `user`.

- [ ] Step 1: Failing tests: Bob GET deals → 403; lost without reason → 422; board totals; invoice
  numbers INV-<year>-0001, -0002 across clients; edit sent invoice → 409; overpay → 422; two payments
  → paid; void then pay → 409; trashed client’s invoices still listed with `clientTrashed: true`.
- [ ] Steps 2–4. Step 5: Commit "Clients (backend): deals pipeline, invoices and payments".

### Task 5: Custom fields, import, merge

**Files:** Create `services/clients/admin.js`; Modify validators, controller, routes; Test api test.

**Interfaces — Produces:** `GET|PUT /clients/fields` (admins write; `{ fields: [{ key, label, type,
options }] }`, max 30; values in `client.custom` validated against type on PATCH);
`POST /clients/import { rows: [object], dryRun }` (≤ 1000 rows, keys = Client field names,
`owner` by email; returns `{ created, errors: [{ row, messages }], duplicates: [{ row, clientId }] }`;
dryRun writes nothing; duplicates skipped); `POST /clients/:id/merge { intoId }` (admin; moves
contacts (source primary demoted), deals, invoices, activity, tasks, prefs, Project/DocItem/
CalendarEvent links; unions tags; fills empty fields of target; system activity; source purged).

- [ ] Step 1: Failing tests per Review Focus (merge case), import dry run vs real, bad custom value 422.
- [ ] Steps 2–4. Step 5: Commit "Clients (backend): custom fields, import and merge".

### Task 6: Links to projects, documents, events; reminder job

**Files:** Modify `models/Project.model.js` (`clientId`), project validators/service (accept
`clientId`; set `client` to the client’s name; `client` text still accepted when no id),
`models/DocItem.model.js` (`clientIds`, index), documents validators/service (attach/detach like
`projectIds`), `models/CalendarEvent.model.js` (`clientId`), calendar validators/service; Create
`services/clients/jobs.js` (`sendClientReminders({ now })`: task due today → `client_task_due` once
per task; invoice newly overdue → owner `client_invoice_overdue` once per invoice; purge clients
trashed > 30 days); Modify `server.js` (add to the 5-minute tick); Add `GET /clients/:id/projects`,
`/documents`, `/events`.

- [ ] Step 1: Failing tests: project created with clientId gets client name; renaming the client
  updates linked projects’ `client`; reminders sent once across two runs; 31-day-old trash purged.
- [ ] Steps 2–4. Step 5: Run the whole backend suite: `npm test` → only the 4 known Teams
  replica-set failures. Commit "Clients (backend): links, reminders and trash purge".

### Task 7: Sample data

**Files:** Create `scripts/seed-clients.js`; Modify `package.json` (`seed:clients`), README (Clients
section); Test `tests/clients.seed.test.js` (runs the seeder’s exported `seedClients({ tenantId })` on
the test DB and asserts coverage: every status, tier, stage, invoice state incl. void and overdue,
every activity kind, a trashed client, a near-duplicate pair, custom fields of all 5 types, every
health band, ≥ 10 projects linked).

- [ ] Steps: failing test → implement (deterministic data, dates relative to now, as spec’s Sample
  data list) → pass → commit "Clients: sample data".

### Task 8: Frontend API and directory page

**Files:** Create `frontend/src/api/clients.api.js`, `frontend/src/pages/Clients.jsx`,
`components/clients/shared.jsx` (status/tier/health badges, money formatter
`formatMoney(amount, currency)`), `components/clients/ClientForm.jsx` (create/edit dialog with
duplicate warning); Modify `App.jsx` (lazy `/clients`, `/clients/:clientId`, `/clients/pipeline`,
`/clients/invoices`; remove `clients` from `temporaryPages`), `site-header.jsx` (`/clients/` → Clients).

Directory per spec: count cards, views row (All, Starred, Pinned, Leads, At risk, Trash), list/cards
toggle, DataTable (filters status/tier/industry/owner/tag, group-by, export, bulk actions), saved
views menu (save current URL state, apply, delete).

- [ ] Verify: `npm run build`; in the browser as admin and as user (no money columns).
- [ ] Commit "Clients (frontend): directory".

### Task 9: Profile — overview, contacts, activity, tasks, settings

**Files:** Create `components/clients/ClientOverview.jsx` (health breakdown bars, key figures, next
tasks, recent activity, revenue by month chart — recharts like `TeamCompletionChart`),
`ClientContacts.jsx`, `ClientActivity.jsx` (composer with kind, date, contacts, @mention picker;
pin; filter by kind), `ClientTasks.jsx`, `ClientSettings.jsx` (custom field values; admins edit field
definitions). Tabs as Teams profile; star/pin/edit in the header; more menu (merge, trash).

- [ ] Verify in browser; commit "Clients (frontend): profile".

### Task 10: Deals, pipeline board, invoices

**Files:** Create `components/clients/ClientDeals.jsx`, `pages/ClientPipeline.jsx` (dnd-kit columns
with keyboard sensor, totals per column, lost-reason dialog), `components/clients/ClientInvoices.jsx`,
`components/clients/InvoiceEditor.jsx` (line items, live totals mirroring `invoiceTotals`),
`components/clients/InvoiceView.jsx` (print stylesheet `@media print` hides app chrome),
`pages/ClientInvoices.jsx`, payment dialog. Add `components/clients/money.js` + `money.test.js`
(vitest) mirroring the backend totals.

- [ ] Verify: vitest PASS, build, drag a deal across stages, record a payment, print preview.
- [ ] Commit "Clients (frontend): pipeline and invoices".

### Task 11: Files, projects, import, merge, cross-module links

**Files:** Create `components/clients/ClientFiles.jsx` (uses Documents `DocumentPicker`),
`ClientProjects.jsx`, `ImportDialog.jsx` + `components/clients/csv.js` + `csv.test.js` (BOM, quoted
commas, CRLF, blank lines; column mapping auto-match by header name), `MergeDialog.jsx`; Modify
Projects form (client picker; free text kept as fallback), `EventFormSheet.jsx` (optional client),
Documents `DetailsSheet.jsx` (clients it is attached to).

- [ ] Verify: vitest, build, import the sample CSV with a bad row, merge the seeded duplicate pair.
- [ ] Commit "Clients (frontend): files, import, merge and links".

### Task 12: End-to-end check
- [ ] Isolated run per the dev-testing notes (`_clients_e2e` DB, backend :5055, Vite :5176 with
  `/api` proxy), `seed` + `seed:clients`; walk every tab as admin, manager and user; mobile 390 px and
  tablet 820 px screenshots; drop the e2e DB. Move both plan files to `plans/archive/`.

## UI checklist (from the Teams audit, 2026-12-17; family: Teams, Documents, Projects)
- [ ] page holder `flex w-full min-w-0 flex-col p-4`; `PageHeader` from `components/admin/shared`
- [ ] views row: `<nav aria-label>` of `Button size="sm"` ghost/secondary with `aria-current`, list/cards
      `ToggleGroup` at `ml-auto` (Documents, Teams)
- [ ] lists: shared `DataTable` with `SelectFilter` filters, `syncUrl`, `storageKey`, export file name
- [ ] count cards: the Teams `Metric` card (dashboard style), 2 → 4 columns
- [ ] profile: in-page `Breadcrumb`, `Tabs variant="line"` in a `no-scrollbar overflow-x-auto border-b`
- [ ] star = filled `fill-amber-400 text-amber-500`, wording Star/Starred
- [ ] dialogs: shared `ui/dialog`, Cancel outline then primary; destructive confirm like Documents
- [ ] fields: `fieldClass` on native input/select/textarea with `<label htmlFor>`
- [ ] errors: the inline `role="alert"` destructive box; toasts via sonner
- [ ] dates: list columns `formatDate` (MMM d, yyyy) with `tabular-nums`; timeline `RelativeTime`
- [ ] code style for new frontend files: double quotes, no semicolons (majority of pages)
