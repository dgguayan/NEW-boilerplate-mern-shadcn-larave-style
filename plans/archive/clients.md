# Clients
Request: replace the placeholder Clients page with a full client-management module — every feature
CRM / agency tools (HubSpot, Pipedrive, HoneyBook, Bonsai, Zoho) put on a clients page, premium ones
included — and sample data that shows every feature.
Branch: `Clients-&-Reports` (starts at d79e27b0, Teams merged). Approved in chat 2026-12-17.

## Intent
Make the workspace work like an agency / service-business tool: see who you work for, what you are
doing for them, what they owe, and how each relationship is going. Reports (next on this branch)
will chart this data, so money and health are stored as real records, not only displayed.

Goals: client directory, client profile, contacts, deals pipeline, invoices and payments, activity
timeline, tasks/follow-ups, files, custom fields, health score, import/export, merge duplicates,
links to Projects, Documents, Calendar and Teams, sample data covering every state.
Non-goals (later phases, need outside services): a login portal for clients, real email sending or
inbox sync, online card payments, e-signatures.
Anti-goals: a second, parallel copy of something the app already has (files stay in Documents,
meetings stay in Calendar events, people stay in Users); a module that needs a MongoDB replica set
(Teams does; Clients must work on the standalone dev database).

## Approaches considered
1. **One `clients` module with its own models, linking out to existing modules (picked).** Clients,
   contacts, deals, invoices, activity, tasks are new collections; projects, documents and events get
   an optional `clientId`. Fits how Documents/Messaging were added; Reports can aggregate directly.
2. Clients as a kind of Team. Reuses roster/tasks/feed, but clients are not internal groups;
   invoices and deals would not fit, and it inherits the replica-set requirement.
3. Money in a separate Billing module. Cleaner separation, but the user asked for one Clients page
   and it doubles navigation for no gain now.

## Data (MongoDB; every document carries `tenantId`; nothing crosses workspaces)
- `Client`: name (unique per workspace, case-insensitive), legalName, status
  `lead|active|inactive|churned`, tier `strategic|key|standard`, industry, source
  `referral|website|event|outbound|partner|other`, website, email, phone, address {line1, line2,
  city, region, postalCode, country}, color, logoUrl, tags[], description, ownerId (account
  manager, a User), teamId (assigned Team, optional), currency (ISO, default workspace USD),
  paymentTermsDays (0–120, default 30), taxId, custom {fieldKey: value}, sentiment
  `happy|neutral|at_risk` (manual), lastContactAt (maintained from timeline), createdBy,
  updatedBy, deletedAt/deletedBy (trash, 30 days, then purged by the existing daily job pattern).
- `ClientContact`: clientId, name, jobTitle, email, phone, role
  `decision_maker|billing|technical|day_to_day|other`, isPrimary (one per client), notes,
  archivedAt.
- `ClientDeal`: clientId, title, value, currency, stage
  `lead|qualified|proposal|negotiation|won|lost`, probability (defaults per stage, editable),
  expectedCloseAt, ownerId, lostReason, closedAt, order (position inside a stage on the board).
- `ClientInvoice`: number (per-workspace sequence `INV-YYYY-0001`), clientId, projectId?, issueDate,
  dueDate (issue + terms by default), items[{description, quantity, unitPrice, taxRate}],
  discount, currency, notes, status `draft|sent|paid|void` (partly paid and overdue are derived:
  amountPaid < total and dueDate passed), payments[{amount, paidAt, method
  `bank_transfer|card|cash|check|other`, reference, recordedBy}], sentAt, voidedAt. Totals are
  computed on the server, never trusted from the client.
- `ClientActivity` (timeline): clientId, kind `note|call|email|meeting|system`, body, contactIds[],
  mentions[userIds], occurredAt, pinned, authorId; system entries are written for status change,
  owner change, deal won/lost, invoice sent/paid/voided, merge.
- `ClientTask`: clientId, title, dueAt, assigneeId, priority `low|medium|high`, doneAt, doneBy.
- `ClientField`: workspace-level custom field definitions — key, label, type
  `text|number|date|select|url`, options[] (select), order. Admins manage them.
- `ClientPref`: per user per client — starred, pinned.
- `ClientView`: per user saved directory views — name, query string (filters/sort/columns from the
  data table's URL state).
- Links: `Project.clientId` (the existing free-text `client` stays as the display name and is kept in
  sync), `DocItem.clientIds[]` (like `projectIds`), `CalendarEvent.clientId`.

## Derived values (server)
- Lifetime value = sum of payments; outstanding = unpaid totals of sent invoices; overdue = the
  outstanding part past due; open pipeline = sum of open deal value × probability.
- Health score 0–100 with its breakdown shown to the user: days since last contact, overdue
  invoices, active projects on track (not past due), open deals, manual sentiment. Bands: healthy
  ≥ 70, needs attention 40–69, at risk < 40.

## Rules (enforced on the server)
- Everyone in the workspace can view clients, contacts, timeline, tasks and files.
- Financials (deal values, invoices, payments, lifetime value, outstanding) are visible to admins,
  superadmins and managers; role `user` gets them stripped from responses and the tabs hidden.
- Create clients: manager and above. Edit/trash a client, its deals and invoices: admins, or the
  client's owner. Anyone who can see a client may add timeline entries and tasks, and edit or delete
  their own entries; admins and the owner may edit any.
- Custom field definitions and merge: admins only. Purge from trash: admins.
- Invoices: only drafts are editable; sent invoices take payments or are voided; paid/void are
  final. Payments cannot exceed the balance.
- Malformed ids → 404; validation → 422 `{ errors }` through the shared `validate` middleware; every
  change is written to the audit log under a new `client` category.
- Notifications (bell, existing `notify()`): you were made a client's owner, you were @mentioned on
  a timeline, a task assigned to you, a task due today (daily reminder job), an invoice you own went
  overdue.

## Frontend
- `/clients` directory (lazy page): page header with Import, New client; count cards (total,
  active, outstanding, at risk); views row All / Starred / Pinned / Leads / At risk / Trash; shared
  DataTable with list and cards layouts, filters (status, tier, industry, owner, tags), group-by,
  column chooser, CSV export, bulk actions (change owner, status, tag, trash), saved views.
- `/clients/pipeline`: deal board across all clients, a column per stage with totals; drag cards
  between stages (dnd-kit, keyboard accessible); won/lost asks for a reason.
- `/clients/invoices`: all invoices with status filters and totals (financial roles only).
- `/clients/:id` profile: header (logo, name, status, tier, owner, star/pin, edit, more menu:
  merge, trash); tabs Overview (health breakdown, key figures, next tasks, recent activity,
  primary contact), Contacts, Projects, Deals, Invoices, Activity, Tasks, Files, Settings (custom
  fields values, owner, team, terms). Invoice view prints cleanly (browser print → PDF).
- Import: CSV upload → column mapping → preview with per-row errors and duplicate warnings → import.
- Duplicate warning on create (same name or website domain), merge dialog picks the survivor.
- Projects page: a client picker replaces the free-text field; Calendar event form and Documents
  details get an optional client link.
- Built the way the Teams/Documents pages are (PageHeader, views row, DataTable, shared dialogs,
  sonner toasts, `fieldClass` inputs); UI checklist is written before the frontend tasks.

## Sample data
`npm run seed:clients` (backend), into the Acme workspace from `npm run seed`, safe to rerun
(it replaces only clients data): ~30 clients covering every status, tier, industry, source and
sentiment, so every health band shows; the 10 names already on seeded projects become clients and
their projects are linked; 2–5 contacts each with primaries; deals in every stage incl. won/lost
with reasons; invoices draft/sent/partly paid/paid/overdue/void with payments; 6–15 timeline
entries each incl. mentions and pinned notes; open, done and overdue tasks; custom fields of every
type; starred/pinned prefs and a saved view for the seed admin; a trashed client; a pair of near
duplicates to demo merge; documents and calendar events linked to a few clients.

## Left to the builder
Exact column widths, card layout, chart choice on Overview, copy wording (following the app's
tone), index choices, and how the daily job is scheduled (follow the existing reminder job).
