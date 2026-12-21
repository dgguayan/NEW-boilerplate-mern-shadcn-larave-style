# Reports Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full Reports area at `/reports`: curated report tabs for every module, built on one
shared report engine, with drill-down both ways, filters, period comparison and exports (phase 1).
Then a custom builder, saved reports, dashboards, goals, schedules, alerts, share links and chart
notes (phase 2). Plus `npm run seed:reports` sample data that shows every feature.

**Architecture:** New `reports` backend module laid out like Clients: models in
`models/Report.model.js`, `validators/reports.validators.js`, `controllers/reports.controller.js`,
`routes/reports.routes.js`, services under `services/reports/`. A catalog of datasets (generic
group-by) and special reports (hand-written functions) answers every chart through one access
gate. Frontend `pages/Reports.jsx` with tabs, plus components in `components/reports/`.

**Tech Stack:** Express 4, Mongoose, Joi, node:test; React 18, react-router 6, shadcn/radix, TanStack
Table (shared DataTable), recharts via `components/ui/chart.jsx`, dnd-kit (dashboard grid), luxon,
sonner; vitest for pure helpers.

**Spec:** `plans/archive/reports.md` (read its "Settled after the builder check" section too).

## Global Constraints
- Every query is scoped by `tenantId`; another workspace's ids return 404.
- No MongoDB transactions: every write must work on a standalone server.
- Malformed `:id` params → 404 via `router.param` (as `clients.routes.js`). Body/query validation
  goes through `middlewares/validate.middleware.js` (422 `{ errors }`).
- Responses through `utils/apiResponse.js` (`success`, `created`). Errors are thrown as
  `Object.assign(new Error(msg), { status })`.
- Access comes from each module's own helpers, never re-implemented:
  - clients: `services/clients/access.js` (`seesMoney`, `canEdit`, `isAdmin`) and the
    directory's visibility filter;
  - projects: `projectFilter(user)` in `services/teams/work.js`;
  - teams: `teamContext` + `permit(context, 'viewWork')` in `services/teams/access.js`;
  - documents: `accessContext` + `canView` in `services/documents.service.js`;
  - calendar: `accessFilter` and `getAnalytics` (`services/analytics.service.js`), roles
    `['manager','admin','superadmin']`.
- Money: role `user` never receives a money dataset or measure. These are absent from
  `/catalog`, and a direct query returns 403 "You don't have access to money figures."
- Money is never summed across currencies. No exchange-rate conversion.
- Range cap 400 days (`MAX_ANALYTICS_DAYS`). Group cap 50 per dimension plus an "Other" row.
  `maxTimeMS: 5000` on every aggregate; a timeout returns 422 "This report took too long. Try a
  shorter range or fewer groups."
- Live aggregation only, with no pre-rolled counters. Each task names every index it adds in its
  report and in the model file. A dataset must stay under `maxTimeMS` at 10× seed volume.
- Time buckets use the request's `zone` (IANA, validated with luxon). Weeks start Monday.
- Overdue invoice rule: `isOverdue(dueDate)` from `services/clients/money.js`
  (`due + 24h <= now`).
- Audit every change: `audit(req, { action: 'report.<verb>', category: 'reports', target, summary })`.
  Add `reports` to `LOG_CATEGORIES`.
- Tests use their own database suffix `_reports_test`; never touch the default MONGO_URI database.
- UI copy follows the app's tone: sentence case, curly quotes “ ” around names, ’ in contractions.
- Messaging datasets are counts only: no message text and no per-person breakdown. Admin and
  superadmin only. Audit datasets are admin and superadmin only.

### Shared names (every task uses these exactly)
- **Reports URL params:** `tab`, `range` (preset), `from`, `to` (ISO dates), `compare`
  (`previous` | `year`), `owner`, `team`, `client`, `tag`, `currency`.
- **Range presets:** `today`, `last7`, `last30`, `last90`, `thisMonth`, `lastMonth`,
  `thisQuarter`, `lastQuarter`, `thisYear`, `lastYear`, `ytd`, `custom`. Default `last90`.
- **Tabs:** `overview`, `revenue`, `pipeline`, `clients`, `projects`, `teams`, `calendar`,
  `documents`, `messaging`, `activity`. Phase 2 adds `saved` and `dashboards`.
- **Drill params on target pages:** Task 8 makes each page accept these.
  - `/clients`: `status`, `tier`, `source`, `owner`, `team`, `tag`, `health`
    (healthy|attention|risk), `noContactDays`.
  - `/clients/pipeline`: `stage`, `owner`, `client`, `outcome` (won|lost), `closedFrom`,
    `closedTo`.
  - `/clients/invoices`: `status`, `client`, `currency`, `ageing`
    (current|1-30|31-60|61-90|90+), `issuedFrom`, `issuedTo`.
  - `/projects`: `status`, `category`, `priority`, `client`, `overdue=1`, `dueFrom`, `dueTo`.
  - `/teams/:id?tab=work`: `status`, `assignee`, `overdue=1`.
  - `/documents`: `type`, `folder`, `doc`.
  - `/audit-trail`: `category`, `status`, `user`, `from`, `to`.
  - `/message-reports`: `status`, `reason`.
  - `/calendar`: `date` + `view=week`. `/calendar/insights`: `range`.

## Review Focus
- **A range with no data, or a brand-new tenant.** Every chart shows its empty state, KPIs show
  0 with change "—", and nothing throws or shows NaN. Tests: Task 1 (engine on an empty tenant)
  and Task 6 (`formatChange(0, 0)` → "—").
- **Mixed currencies.** USD and EUR invoices in one range give two separate totals, never one sum.
  KPI and charts default to the currency with the most value. Tests: Task 2 and Task 6.
- **A time-zone edge.** A payment at 23:30 UTC on 31 March, viewed in `Asia/Manila`, buckets into
  April. Monthly buckets in `America/New_York` cover DST without a missing or doubled day.
  Test: Task 1.
- **Role `user` reaching money another way.** Through `/query` with a money measure, a saved
  report shared to them, a dashboard widget, a goal, an alert or a scheduled snapshot, they get
  403 or an "unavailable" state, never figures. Tests: Tasks 1, 9 and 10.
- **A drill link from a group that is "Other", a deleted owner, or a trashed client.** It still
  opens a page (the unfiltered set, or the closest filter plus a toast), never a 404 or a blank
  table. Tests: Task 1 (drill builder) and Task 8 (pages).

---

## File map
- **Backend (create):**
  - `models/Report.model.js` (ClientStatusChange is added to `models/Client.model.js` instead;
    phase 2 adds SavedReport, ReportDashboard, ReportGoal, ReportSchedule, ReportSnapshot,
    ReportAlert, ReportShareLink, ReportNote)
  - `services/reports/range.js`, `catalog.js`, `engine.js`, `drill.js`, `datasets/clients.js`,
    `datasets/sales.js`, `datasets/work.js`, `datasets/content.js`, `overview.js`, `library.js`
    (saved, dashboards, notes), `goals.js`, `jobs.js`, `share.js`
  - `validators/reports.validators.js`, `controllers/reports.controller.js`,
    `routes/reports.routes.js`, `scripts/seed-reports.js`
  - `tests/reports.unit.test.js`, `tests/reports.api.test.js`, `tests/reports.library.test.js`,
    `tests/reports.seed.test.js`
- **Backend (modify):** `app.js`, `server.js`, `package.json`, `models/AuditLog.model.js`,
  `models/Notification.model.js`, `models/Client.model.js`, `services/clients/directory.js`,
  `services/clients/admin.js`, `routes/public.routes.js`, README.
- **Frontend (create):**
  - `api/reports.api.js`, `pages/Reports.jsx`, `pages/ReportBuilder.jsx`, `pages/ReportDashboard.jsx`,
    `pages/ReportSnapshot.jsx`, `pages/public/SharedReport.jsx`
  - `components/reports/` (`params.js`, `format.js`, `csv.js`, `ReportChart.jsx`, `KpiCard.jsx`,
    `ReportTable.jsx`, `FilterBar.jsx`, `tabs/*.jsx`, dialogs), with tests `params.test.js`,
    `format.test.js`, `csv.test.js`
- **Frontend (modify):** `App.jsx`, `site-header.jsx`, `index.css` (print), the Clients, Pipeline,
  Invoices, Projects, Teams Work tab, Documents, Logs, MessageReports and CalendarInsights pages
  (drill params and reverse links).

---

# Phase 1

### Task 1: Engine, range, catalog, access gate, first datasets

**Files:**
- Create: `services/reports/{range.js,catalog.js,engine.js,drill.js}`,
  `services/reports/datasets/clients.js` (the plain `clients` dataset only), `validators/reports.validators.js`,
  `controllers/reports.controller.js`, `routes/reports.routes.js`
- Modify: `app.js` (mount `/api/reports`), `models/AuditLog.model.js` (add `reports`), the audit-trail
  page's category labels if they are a fixed list
- Test: `tests/reports.unit.test.js`, `tests/reports.api.test.js`

**Interfaces — Produces:**
- `range.js`:
  - `resolveRange({ preset, from, to, compare }, zone, now = new Date()) → { start, end,
    previous: { start, end } | null, label }`. `end` is exclusive. A custom `to` includes that whole
    day. Throws 422 for more than 400 days, `start >= end`, or an unknown zone.
  - `buckets(start, end, interval, zone) → [{ key: 'YYYY-MM-DD', start, end }]`. `interval` is one
    of day, week, month, quarter or year. Keys are the bucket's local start date.
- `catalog.js`:
  - `register(entry)`, `getEntry(key)`, `catalogFor(user) → [{ key, label, module, kind:
    'dataset'|'special', dateFields, defaultDateField, dimensions:[{key,label,kind}],
    measures:[{key,label,format,money}] }]`. The result is filtered by `entry.roles` and money.
  - Entry shape: `{ key, label, module, kind, roles?, money?, source(user) → Promise<{ model,
    match, pre?: pipelineStages[] }>, dateFields, dimensions: { [key]: { label, kind:
    'enum'|'ref'|'tag'|'bool', path, ref?: 'User'|'Client'|'Team'|'Project', labels? } },
    measures: { [key]: { label, op, path?, money?, format } }, filters: [dimKeys],
    drill(keys, query) → path, currencyPath? }`.
  - A special entry has `run({ user, range, filters, zone, query }) → Promise<{ rows, totals?,
    meta? }>` instead of `source`/`measures`.
- `engine.js`: `runQuery(user, query) → { rows: [{ keys:{[dim]:{value,label}}, value, currency?,
  previous?, change?, drill }], totals: { value, byCurrency? }, previousTotals?, truncated, meta: {
  measure, format, dims, interval?, currencies? } }`.
  - `change` = `(value − previous) / previous × 100`, rounded to 1 decimal; `null` when previous
    is 0.
  - Time series fill empty buckets with 0.
  - `ref` keys resolve to names in one batched lookup per ref type. A missing ref gets the label
    "Former account" for User, and "Deleted" otherwise.
  - Money measures add currency as a hidden group. With `filters.currency` only that currency is
    returned, and without it every currency is returned with `meta.currencies` sorted by value,
    largest first.
  - Over 50 groups: the top 50 by value, plus `{ keys: { [dim]: { value: '__other', label:
    'Other' } } }` whose drill is the unfiltered drill.
  - Wraps aggregates with `.option({ maxTimeMS: 5000 })` and maps Mongo error code 50 to the
    Global 422.
- `drill.js`: `drillPath(base, params) → string`. It drops null and empty values, uses
  `URLSearchParams`, and maps `'__other'` to omitting that param.
- **Endpoints:**
  - `GET /reports/catalog` → `{ datasets: catalogFor(user), seesMoney, tabs: [tab keys the
    viewer may see] }`.
  - `POST /reports/query` (body = query) → `runQuery`.
  - Query schema: `{ dataset, measure, groupBy: [≤2 dims], dateField?, interval?, range: {
    preset } | { from, to }, compare?, filters?: { owner, team, client, tag, currency, status,
    … }, sort?: 'value'|'label', limit?: 1–50, zone }`.
  - Unknown dataset → 404. A measure or dimension not in the entry → 422. Role not allowed → 403.
    Money for `user` → 403 with the Global message.
- `clients` dataset: `source` uses the same visibility the Clients directory applies to the
  viewer (non-trashed). Dimensions: `status`, `tier`, `source`, `owner` (ref User), `team` (ref
  Team), `tag`, `sentiment`. Measure: `count`. Date fields: `createdAt`, `lastContactAt`. Drill →
  `/clients?…` with the Global drill params.

- [ ] **Step 1: Write the failing unit tests**
  - `resolveRange({preset:'lastMonth'}, 'Asia/Manila', new Date('2026-04-01T00:30:00Z'))` → March
    1–31 in Manila.
  - `last90` with `compare: 'previous'` → a previous span of equal length ending at start.
  - `compare: 'year'` → the same dates one year earlier.
  - Custom range of 401 days → 422.
  - `buckets` by month over Mar–Apr in `America/New_York` → 2 buckets, no gap.
  - A payment at `2026-03-31T23:30:00Z` falls in the April bucket for `Asia/Manila`.
  - `drillPath('/clients', { tier: 'strategic', owner: '__other', tag: '' })` →
    `/clients?tier=strategic`.
- [ ] **Step 2: Write the failing API tests**
  Use the pattern of `clients.api.test.js`: a workspace with Alice (manager), Bob (user), Admin,
  and an Outsider in another tenant.
  - The catalog for Bob has no money measure.
  - Bob queries a registered money test entry → 403 with the message.
  - Group `clients` by status → counts match the seeded clients, and Bob only counts the clients
    he can see.
  - Outsider's clients never counted.
  - Group by owner where one owner is deleted → "Former account".
  - 60 tags → 50 rows + "Other", `truncated: true`.
  - Empty tenant → `rows: []`, totals 0, no throw.
  - Unknown dataset → 404, bad measure → 422, 401-day range → 422.
- [ ] **Step 3: Run** `node --test tests/reports.unit.test.js tests/reports.api.test.js` → FAIL.
- [ ] **Step 4: Implement**, then run again → PASS.
- [ ] **Step 5: Commit** "Reports (backend): engine, ranges, catalog and access".

### Task 2: Client lifecycle records and the sales datasets

**Files:**
- Create: `services/reports/datasets/sales.js`. Extend `datasets/clients.js` with the specials.
- Modify: `models/Client.model.js` (add `ClientStatusChange { tenantId, clientId, from, to, at,
  byId }`, index `{ tenantId:1, at:1 }`); `services/clients/directory.js` (single and bulk status
  change, and create with status ≠ lead writes `from: null`); `services/clients/admin.js` (import
  writes create records; merge moves the source's records to the survivor)
- Test: extend `tests/reports.api.test.js` and `tests/clients.api.test.js`

**Interfaces — Produces:** catalog entries, all money except `clientLifecycle` and `clientHealth`.
- **`deals`:** measures `count`, `value` (sum, money), `avgValue` (avg, money). Dimensions
  `stage`, `owner`, `client` (ref Client), `source` (the client's source via lookup). Dates
  `createdAt`, `closedAt`, `expectedCloseAt`. Drill → `/clients/pipeline`.
- **`invoices`:** measures `count` and `total` (money, from `invoiceTotals`; computed in JS after
  a bounded `find` is acceptable if `$group` can't express it — state which). Dimensions
  `status`, `client`, `currency`. Dates `issueDate`, `dueDate`. Drill → `/clients/invoices`.
- **`payments`:** measure `amount` (sum, money). Dimensions `method`, `client`. Date `paidAt`.
  Excludes payments on void invoices.
- **`pipelineFunnel` (special):**
  - rows per stage in `DEAL_STAGES` order: `{ stage, count, value, conversion }`, where
    conversion = share of deals that reached this stage or later;
  - `totals: { winRate, avgCycleDays, avgDealValue }`, where winRate = won ÷ (won + lost) closed
    in range, and is `null` when nothing closed;
  - `lostReasons: [{ reason, count }]` ("No reason given" for empty).
- **`forecast` (special):** weighted value = round per deal (`cents(value × probability ÷ 100)`,
  probability defaulting to `STAGE_PROBABILITY[stage]`) by `expectedCloseAt` month. It covers the
  next 6 months from today in `zone`, plus a "No date" row, and excludes won and lost deals.
- **`invoiceAgeing` (special):**
  - Buckets `current`, `1-30`, `31-60`, `61-90`, `90+` of outstanding balance per currency, over
    non-draft, non-void, unpaid invoices.
  - Days overdue = whole days since `dueDate + 24h`. The first overdue day is bucket `1-30`.
  - Drill → `/clients/invoices?ageing=…`.
- **`revenueSummary` (special):**
  - per interval: `invoiced` (by issueDate, non-draft, non-void), `collected` (payments by paidAt),
    and `outstanding` at bucket end;
  - `totals: { avgDaysToPay }` over fully paid invoices in range;
  - `topClients: [{ client, revenue }]` (top 10 by payments in range) and `topLifetime` (top 10
    all-time).
  - Everything is per currency.
- **`clientLifecycle` (special, not money):**
  - per interval: `new` (createdAt), `churned` (status change to `churned`), `reactivated`
    (`churned`|`inactive` → `active`), and `net` = new − churned;
  - `meta.historyStart` = the earliest `ClientStatusChange.at`.
- **`clientHealth` (special, not money):**
  - `bands: { healthy, attention, risk }`. Use the money-free score for role `user`, as in
    Clients.
  - `atRisk: [{ client, score, ownerName }]` up to 20.
  - `noContact: [{ client, lastContactAt, days }]` where `filters.noContactDays` (14|30|60|90,
    default 30) has passed or there was never any contact.

- [ ] **Step 1: Failing tests**
  - Status change single and bulk → `ClientStatusChange` rows; merge moves them; import writes them.
  - USD 100 + EUR 50 invoices → two totals, never 150.
  - Ageing with dueDate = now − 24h exactly → `1-30`; dueDate = now − 23h → `current`.
  - Win rate with nothing closed → `null`.
  - Forecast deal without `expectedCloseAt` → "No date".
  - A payment on a void invoice is excluded.
  - Bob gets 403 on `deals`, but `clientLifecycle` returns 200.
  - `noContactDays=14` lists a client last contacted 15 days ago.
- [ ] **Step 2: Run → FAIL. Step 3: Implement. Step 4: Run → PASS.** Also run
  `tests/clients.api.test.js` and `tests/clients.unit.test.js` (still green).
- [ ] **Step 5: Commit** "Reports (backend): client lifecycle and sales reports".

### Task 3: Projects, teams and calendar datasets

**Files:** Create `services/reports/datasets/work.js`. Test: extend `tests/reports.api.test.js`.

**Interfaces — Produces:**
- **`projects`:** source `projectFilter(user)`.
  - Dimensions `status`, `category`, `priority`, `client` (ref Client via `clientId`; the label
    falls back to the `client` text), `owner` (createdBy).
  - Measures `count`, plus `budget` and `spent` (both money; the currency is the linked client's,
    else `USD`).
  - Dates `createdAt`, `dueDate`, `completedAt`.
  - Bool dimension `overdue` (not completed and `dueDate < now`).
  - Drill → `/projects`.
- **`projectBudget` (special, money):** `[{ project, client, currency, budget, spent, usedPct,
  invoiced, overBudget }]`. `invoiced` = invoices of the linked client in range in the same
  currency. Sorted by `usedPct` descending, up to 50.
- **`teamTasks`:**
  - Source: tasks whose team the viewer may `viewWork`. Add `visibleWorkTeamIds(user) →
    ObjectId[]` in `work.js`, built from `teamContext` + capabilities per team. Admins see all
    non-deleted teams.
  - Dimensions `status`, `priority`, `team` (ref Team), `assignee` (ref User).
  - Measure `count`. Dates `createdAt`, `dueAt`, `completedAt` ("completed in range" = completedAt
    in range AND status `completed`). Bool `overdue`.
  - Drill → `/teams/:teamId?tab=work&…`, or `/teams` when grouped across teams.
- **`teamWorkload` (special):** per person across visible teams: `{ user, open, overdue, blocked,
  completed, availability }`. Mirrors `services/teams/work.js` rules (task state, not
  TeamActivity).
- **`calendar` (special, roles manager/admin/superadmin):** calls `getAnalytics({ user, start,
  end, zone })` and returns its payload under `rows`/`meta`. Drill per week → `/calendar?date=
  <week start>&view=week`. Header link → `/calendar/insights?range=…`.

- [ ] **Step 1: Failing tests**
  - Bob sees only his own projects.
  - A private team's tasks are not counted for a non-member and are counted for its member.
  - A reopened task (status back to todo, `completedAt` kept) is not counted as completed.
  - Overdue project counted; completed-late project not overdue.
  - Bob → 403 on `calendar`.
  - `projectBudget` matches only same-currency invoices.
- [ ] **Step 2–4: Run → FAIL, implement, run → PASS.**
- [ ] **Step 5: Commit** "Reports (backend): project, team and calendar reports".

### Task 4: Documents, messaging and activity datasets; overview

**Files:** Create `services/reports/datasets/content.js`, `services/reports/overview.js`. Test: extend
`tests/reports.api.test.js`.

**Interfaces — Produces:**
- **`documents`:** only items `canView` for the viewer's `accessContext`, files not trashed.
  - Dimensions `type` (by extension/mime group: document, spreadsheet, presentation, image,
    pdf, archive, other), `folder`, `owner`.
  - Measures `count`, `bytes` (format `bytes`). Date `createdAt`.
- **`docActivity`:** over DocActivity for visible docs. Dimensions `action`, `doc` (ref DocItem).
  Measure `count`. Date `createdAt`.
- **`docShares` (special):** `{ active, expired, revoked }` link counts for visible docs.
- **`messages`:** admin/superadmin only.
  - Dimensions `conversationType` (direct|group|channel). Measures `count` and
    `activeConversations` (distinct conversationId). Date `createdAt`.
  - No user dimension, no text.
- **`messageReports`:** admin/superadmin only. Dimensions `status`, `reason`. Measure `count`.
  Drill → `/message-reports`.
- **`audit`:** admin/superadmin only. Dimensions `category`, `status`, `user` (ref User).
  Measure `count`. Date `createdAt`. Drill → `/audit-trail`.
- **`GET /reports/overview?range…&compare&zone&currency`** → `{ kpis: [{ key, label, value, format,
  currency?, previous, change, spark: [numbers per bucket], drill }] }`.
  - KPI keys, in order: `collected`, `outstanding`, `overdue`, `winRate`, `newClients`,
    `atRiskClients`, `activeProjects`, `overdueProjects`, `tasksCompleted`, `eventsHeld`.
  - For role `user`, the money KPIs and `winRate` are absent; so is `eventsHeld` without calendar
    access.
  - Built by calling `runQuery` and the specials, not by new aggregates.

- [ ] **Step 1: Failing tests**
  - A private document the viewer can't open is not counted.
  - Manager → 403 on `messages` and `audit`; admin → 200.
  - The messages result has no per-user key anywhere.
  - Overview for Bob has exactly `newClients, atRiskClients, activeProjects, overdueProjects,
    tasksCompleted`.
  - Overview on an empty tenant → all values 0, `change: null`.
- [ ] **Step 2–4: Run → FAIL, implement, run → PASS.**
- [ ] **Step 5: Commit** "Reports (backend): documents, messaging, activity and overview".

### Task 5: Sample data, phase 1

**Files:** Create `scripts/seed-reports.js` and `tests/reports.seed.test.js`. Modify `package.json`
(`seed:reports`) and the README (a section like seed:clients).

Runs after `seed` and `seed:clients` in the first tenant those created. It is idempotent: every
record it adds carries `seedTag: 'reports'`, or is listed in a seed registry collection if a model
can't take the field; state which. `--reset` removes only those records.

It adds 18 months of history ending today:
- backdated payments every month, in USD and EUR;
- invoices in every ageing bucket;
- 3–6 deals won and lost per quarter, with varied lost reasons and some deals without
  `expectedCloseAt`;
- client created dates spread out, with `ClientStatusChange` churn and reactivations;
- projects completed on time, late and over budget, plus overdue ones;
- team tasks completed weekly across 3 teams (one private), some blocked and some overdue;
- calendar events across weeks;
- document uploads and views;
- messages per day across direct, group and channel conversations;
- audit entries across categories.

- [ ] **Step 1: Failing test:** run against `_reports_test`, then `runQuery` for every catalog
  entry over `last90` and `lastYear` returns at least one non-zero row, and a second run adds
  nothing. Calls refuse to run when the DB name equals the default MONGO_URI database name.
- [ ] **Step 2–4: Run → FAIL, implement, run → PASS.**
- [ ] **Step 5: Commit** "Reports: sample data".

### Task 6: Frontend shell, filter bar, chart kit, overview

**Files:**
- Create: `api/reports.api.js` (`getCatalog`, `runReport(query, { signal })`,
  `getOverview(params, { signal })`), `pages/Reports.jsx`, `components/reports/{params.js,format.js,
  csv.js,FilterBar.jsx,ReportChart.jsx,KpiCard.jsx,ReportTable.jsx,ReportCard.jsx,tabs/OverviewTab.jsx}`,
  and tests `params.test.js`, `format.test.js`, `csv.test.js`
- Modify: `App.jsx` (lazy `/reports`; remove `reports` from `temporaryPages`), `site-header.jsx`,
  `index.css` (print rules like the Clients print CSS)

**Interfaces — Produces:**
- `params.js`:
  - `readReportParams(searchParams) → { tab, range, from, to, compare, owner, team, client, tag,
    currency }` with defaults (`tab: 'overview'`, `range: 'last90'`);
  - `writeReportParams(searchParams, patch) → URLSearchParams`, which drops defaults;
  - `toQuery(params, zone) → { range, compare, filters, zone }`.
- `format.js`:
  - `formatValue(value, format, currency)` handles number, money, percent, duration (days) and
    bytes;
  - `formatChange(value, previous)` gives "+12.5%", "−3%", or "—" when previous is 0 or missing;
  - `changeTone(change, goodWhen = 'up')` → `'good'|'bad'|'neutral'`. Overdue-type KPIs pass
    `'down'`.
- `csv.js`: `toCsv(rows, columns, { title, rangeLabel, filtersLabel }) → string`. Its first lines
  are the title, range and filters, then a header row. It escapes quotes, commas and newlines and
  prefixes cells starting with `= + - @` with `'`.
- `ReportCard`: `{ title, description?, query | special, chart: 'bar'|'stackedBar'|'line'|'area'|
  'donut'|'funnel'|'table'|'number', allowTypes?, goodWhen? }`.
  - It loads with `runReport` and aborts on change.
  - It has loading skeleton, empty ("Nothing in this range" + "Change range" button), and error +
    Retry states.
  - Its ⋯ menu offers: chart type switch, View data (table), Download CSV. Phase 2 hook:
    `extraActions` prop.
  - A click on a bar, slice or row → `navigate(row.drill)`.
- `FilterBar`:
  - Range select with the presets plus a custom date pair, a compare select, and owner, team,
    client, tag and currency pickers fed by `/catalog`.
  - A filter that is irrelevant to the current tab is disabled with the tooltip "Not used on this
    tab".
  - Reset clears everything but `tab`.
- Tabs from `catalog.tabs`, as underline tabs like the Clients profile, with horizontal scroll at
  phone width.
- Overview: KPI grid (2 per row on phones, 5 on wide screens) from `getOverview`, then 4
  `ReportCard`s:
  - revenue vs invoiced, a line from `revenueSummary`;
  - pipeline by stage, a bar from `pipelineFunnel`;
  - projects by status, a donut;
  - tasks completed per week, an area.
  - A money card is not rendered when `seesMoney` is false.
- Currency: when `meta.currencies.length > 1` a card shows a small switcher (default the first)
  and the note "Also in EUR, GBP".
- Header actions: Export ▾ (CSV of each table on the tab) and Print.

- [ ] **Step 1: Failing vitest**
  - `formatChange(0, 0)` → "—".
  - `formatChange(110, 100)` → "+10%".
  - `toCsv` escapes `"a,b"` and prefixes `=SUM(1)` with `'`.
  - `readReportParams(new URLSearchParams('tab=bogus'))` → tab `overview`.
  - `writeReportParams` drops `range=last90`.
  - `toQuery` with `range=custom&from=2026-01-01&to=2026-01-31` → range `{ from, to }`.
- [ ] **Step 2: Run** `npx vitest run src/components/reports` → FAIL. **Step 3: Implement. Step 4:** run →
  PASS, and `npm run build` OK.
- [ ] **Step 5: Commit** "Reports (frontend): page shell, filters, chart kit and overview".

### Task 7: Frontend report tabs

**Files:** Create `components/reports/tabs/{RevenueTab,PipelineTab,ClientsTab,ProjectsTab,TeamsTab,
CalendarTab,DocumentsTab,MessagingTab,ActivityTab}.jsx`.

Each tab is a grid of `ReportCard`s plus `ReportTable`s, built only from catalog entries from
Tasks 1–4:
- **Revenue:** collected vs invoiced (line), outstanding at month end (area), ageing (bar, each
  bar drills), payments by method (donut), top clients by revenue and lifetime (tables),
  avg days to pay (number).
- **Pipeline:** funnel, win rate (number), avg cycle (number), avg deal (number), won/lost per
  month (stacked bar), forecast next 6 months (bar), lost reasons (bar), deals by owner (bar).
- **Clients:** new vs churned vs reactivated (stacked bar + net line), by status, tier and source
  (donuts), health bands (bar), at-risk and no-contact tables (with a 14/30/60/90 select),
  history-start note.
- **Projects:** by status (donut), overdue (table), completed per month (bar), by category
  (bar), budget vs spent (table, money only).
- **Teams:** tasks completed per week (area), open, overdue and blocked by team (stacked bar), and
  workload (table with availability badge, as on the Teams Work tab).
- **Calendar:** events per week, by weekday, by category, fill rate, resource use, plus the
  "Open calendar insights" link.
- **Documents:** uploads per month, storage by type (bytes), views/downloads per month, top viewed
  (table), share links (numbers).
- **Messaging:** messages per day (area), by conversation type (donut), active conversations
  (number), moderation reports by status (bar). It carries the note "Counts only. Message content
  is never included."
- **Activity:** actions per day (area), by category (bar), failures (bar), top users (table).

- [ ] **Verify:** `npm run build`. In the browser on a test copy (separate DB and ports per memory
  `dev-environment-testing`), every tab renders seeded data as admin. As Bob, no money, and no
  Messaging or Activity tabs. At 390 px, no sideways scroll.
- [ ] **Commit** "Reports (frontend): report tabs".

### Task 8: Drill-down targets and reverse links

**Files:** Modify `pages/Clients.jsx`, `ClientPipeline.jsx`, `ClientInvoices.jsx`, `Projects.jsx`,
the Teams Work tab component, `Documents.jsx`, `Logs.jsx`, `MessageReports.jsx`,
`CalendarInsights.jsx`, plus small pure helpers with vitest where parsing is non-trivial.

- Each page reads the Global drill params on load and applies them as its filters. Where the
  page's `DataTable` filters come from `readTableUrlState`, map the drill param onto that column id.
  Unknown values are ignored.
- A drill param a page can't apply shows one toast: "Some report filters couldn’t be applied
  here." A visible "Filtered from Reports · Clear" chip appears while drill params are present.
- Reverse links:
  - Clients directory header: "Reports" → `/reports?tab=clients`.
  - Client profile Overview: "See in Reports" → `/reports?tab=revenue&client=<id>` for
    money-seeing users, `tab=clients` otherwise.
  - Pipeline → `tab=pipeline`. Invoices → `tab=revenue`. Projects → `tab=projects`.
  - Team Work tab → `/reports?tab=teams&team=<id>`.
  - Calendar insights → `/reports?tab=calendar`.
  - Audit trail → `tab=activity` (admins).
  - Message reports → `tab=messaging`.

- [ ] **Step 1: Failing vitest** for each non-trivial param parser, e.g. `ageing=31-60` → the
  invoice filter that keeps only 31–60 days overdue, using the shared overdue rule.
- [ ] **Step 2–4: Run → FAIL, implement, run → PASS.** `npm run build`. In the browser, click one
  drill per tab and land on a filtered page. A drill from "Other" lands unfiltered. A drill with a
  deleted owner shows the chip and the toast, not an error.
- [ ] **Step 5: Commit** "Reports: drill-down to source pages and links back".

# Phase 2

### Task 9: Saved reports, dashboards, chart notes (backend)

**Files:**
- Create: `models/Report.model.js` (SavedReport, ReportDashboard, ReportNote; phase 2 models go
  here), `services/reports/library.js`
- Modify: validators, controller, routes
- Test: `tests/reports.library.test.js`

**Interfaces — Produces:**
- **`SavedReport`:** `{ tenantId, ownerId, name ≤80, description ≤300, config: query without
  zone, chart, visibility: 'private'|'team'|'tenant', teamId?, deletedAt, timestamps }`.
  `ReportFavorite` is per user: `{ tenantId, userId, savedReportId }`, unique.
- **`ReportDashboard`:** `{ tenantId, ownerId, name, visibility, teamId?, widgets: [{ id,
  savedReportId? | config?, chart, title?, x, y, w (1–12), h (1–8) }] ≤24, range?, filters?,
  deletedAt }`. `ReportPref` is `{ tenantId, userId, defaultDashboardId }`.
- **`ReportNote`:** `{ tenantId, savedReportId, date, text ≤200, createdBy }`.
- Visibility check `canSeeShared(user, item)`: owner, tenant, or team where the user is a
  current member of `teamId` (Teams membership, not left). Edit and delete: owner or admin.
- **Endpoints:**
  - `GET /reports/saved?scope=mine|shared|favorites&q=`, `POST /reports/saved`, `GET|PATCH|DELETE
    /reports/saved/:id`, `POST /reports/saved/:id/duplicate`, `PUT /reports/saved/:id/favorite
    { favorite }`, `POST /reports/saved/:id/run { range?, filters?, zone }` → `runQuery` as the
    viewer.
  - `GET|POST /reports/dashboards`, `GET|PATCH|DELETE /reports/dashboards/:id`,
    `PUT /reports/dashboards/:id/default`.
  - `GET|POST /reports/saved/:id/notes`, `DELETE /reports/notes/:noteId`.
- Save validates `config` through the Task 1 query schema plus `catalogFor(owner)`. Run as a viewer
  without access → 200 `{ unavailable: true, reason: 'money'|'access' }`, not 403, so dashboards
  render a placeholder.
- Audit entries: `report.saved|updated|deleted`, `dashboard.saved|updated|deleted`.

- [ ] **Step 1: Failing tests**
  - A private report is invisible to others.
  - A team report is visible to a team member and not to a former member.
  - Bob runs a shared money report → `unavailable: 'money'`.
  - A dashboard with 25 widgets → 422.
  - Bob can't PATCH Alice's report.
  - Favorites list.
  - Duplicate makes a private copy owned by the caller.
  - A note longer than 200 characters → 422.
- [ ] **Step 2–4: Run → FAIL, implement, run → PASS.**
- [ ] **Step 5: Commit** "Reports (backend): saved reports, dashboards and notes".

### Task 10: Goals, schedules, snapshots, alerts (backend)

**Files:**
- Create: `services/reports/goals.js`, `services/reports/jobs.js`
- Modify: `models/Report.model.js`, `models/Notification.model.js` (add `report_scheduled` and
  `report_alert`), `server.js` (call `runReportJobs()` from the existing tick), validators,
  controller, routes
- Test: extend `tests/reports.library.test.js`

**Interfaces — Produces:**
- **`ReportGoal`:**
  - Shape `{ tenantId, ownerId, name, config: single-number query (no groupBy), target > 0,
    period: 'month'|'quarter'|'year', timeZone, visibility, teamId?, deletedAt }`. Only managers
    and admins create goals.
  - `GET /reports/goals` → `[{ goal, current: { value, pct, status:
    'reached'|'onTrack'|'behind' }, history: [{ periodStart, value, target }] (last 6) }]`.
  - Status: `reached` when value ≥ target. `onTrack` when value ≥ target × elapsed fraction of the
    period. Otherwise `behind`.
  - Money goals are hidden from role `user`.
- **`ReportSchedule`:** `{ tenantId, ownerId, savedReportId | dashboardId, frequency:
  'daily'|'weekly'|'monthly', weekday 1–7?, monthDay 1–28?, hour 0–23, timeZone, recipients:
  userIds ≤50, active, lastRunAt, nextRunAt }`. Max 20 per tenant (422 "A workspace can have up
  to 20 schedules.").
  - `nextRunAt(schedule, after) → Date` in `jobs.js` (exported for tests).
  - `POST /reports/schedules/:id/run-now`, plus pause and resume through PATCH `active`.
- **`ReportSnapshot`:** `{ tenantId, scheduleId?, recipientId, title, range, data, createdAt }`
  with a TTL index of 90 days. `GET /reports/snapshots/:id` is for its recipient only (404
  otherwise).
- **`ReportAlert`:** `{ tenantId, ownerId, name, config: single-number query, condition:
  'above'|'below'|'changeBy', threshold, checkEvery: 'hour'|'day', recipients, cooldownHours
  default 24, active, lastCheckedAt, lastTriggeredAt, lastValue }`. It is evaluated as the owner.
  A recipient who can't see the dataset is skipped.
- **`runReportJobs(now = new Date())`:**
  - Claims due schedules and alerts one at a time with `findOneAndUpdate({ tenantId, _id,
    nextRunAt: { $lte: now }, claimedAt: null or stale > 10 min })`, as Clients jobs do.
  - For each schedule recipient it runs the report as that recipient, then writes a snapshot plus
    a `report_scheduled` notification (link `/reports/snapshots/:id`).
  - A recipient without access gets no snapshot, and the owner gets one `report_scheduled` notice
    "Skipped for <name>: no access".
  - Alerts notify on a true condition outside the cooldown (`report_alert`, the body has the value
    and threshold, the link is the drill).
- Audit entries: `goal.*`, `schedule.*`, `alert.*`.

- [ ] **Step 1: Failing tests**
  - `nextRunAt` for weekly Monday 08:00 in `Asia/Manila` from a Sunday.
  - Monthly day 28 in February.
  - Goal status maths at 50% of the month with 40% of target → `behind`, and 60% → `onTrack`.
  - Two `runReportJobs` calls at once → one snapshot per recipient, not two.
  - Bob as a recipient of a money schedule → no snapshot, and the owner is notified.
  - An alert inside its cooldown does not notify again.
  - The 21st schedule → 422.
  - A snapshot read by someone else → 404.
- [ ] **Step 2–4: Run → FAIL, implement, run → PASS.**
- [ ] **Step 5: Commit** "Reports (backend): goals, schedules and alerts".

### Task 11: Share links (backend)

**Files:** Create `services/reports/share.js`. Modify `models/Report.model.js`,
`routes/public.routes.js` (or a new public router mounted like the documents shared-file route),
validators, controller and routes. Test: extend `tests/reports.library.test.js`.

**Interfaces — Produces:**
- **`ReportShareLink`:** `{ tenantId, token (crypto 32 bytes, base64url, unique), savedReportId |
  dashboardId, createdBy, expiresAt (1|7|30 days), revokedAt, views, snapshot: { title, range,
  data, takenAt } }`.
  - The snapshot is computed as the creator at creation.
  - Only managers and admins create links. The creator or an admin revokes them.
- `GET /reports/share-links` lists the caller's links (all of them for admins).
- `POST /reports/share-links { savedReportId|dashboardId, days }` and
  `POST /reports/share-links/:id/revoke`.
- **Public `GET /api/public/reports/:token`** → `{ title, range, data, takenAt, expiresAt }`, and
  increments `views`.
  - 404 "This link has expired or was turned off." when the link is expired, revoked, or its
    creator is deactivated or deleted, or is no longer a manager or admin.
  - Rate-limited like the documents shared file.
- Audit entries: `report.share_created`, `report.share_viewed` (at most once per link per hour),
  `report.share_revoked`.

- [ ] **Step 1: Failing tests**
  - Bob can't create a link.
  - A link opens without a sign-in.
  - Expired → 404; revoked → 404.
  - The creator demoted to user → 404.
  - A snapshot taken by Alice is unchanged after new data is added.
  - The token is not guessable (length ≥ 43).
- [ ] **Step 2–4: Run → FAIL, implement, run → PASS.**
- [ ] **Step 5: Commit** "Reports (backend): share links".

### Task 12: Sample data, phase 2

Extend `scripts/seed-reports.js`, using the same `seedTag` and `--reset`:
- 4 saved reports: Alice private, a team report, a tenant report, and a money report shared with
  the tenant (shows "unavailable" for a plain user);
- favourites;
- 2 dashboards, one set as the admin's default, each with 4–6 widgets;
- 3 goals: one reached, one on track, one behind, computed against the seeded data so the statuses
  hold today;
- 2 schedules (weekly, monthly), each with one past snapshot and its notification;
- 3 alerts: "Overdue invoices above 10,000 USD" (triggered yesterday), "Win rate below 30% this
  quarter", and "No new clients in 14 days";
- 1 active share link and 1 expired;
- 3 chart notes on the revenue report.

- [ ] Extend `tests/reports.seed.test.js`: the statuses of the 3 goals are as named, and a re-run
  adds nothing. Run → PASS.
- [ ] Commit "Reports: phase 2 sample data".

### Task 13: Builder and saved reports (frontend)

**Files:** Create `pages/ReportBuilder.jsx` and `components/reports/{SavedList.jsx,SaveReportDialog.jsx}`;
add `tabs/SavedTab.jsx`. Modify `App.jsx` (`/reports/builder`, `/reports/builder/:id`) and
`ReportCard` (`extraActions`: "Save as report", "Pin to dashboard").

- Builder at `/reports/builder`:
  - The left panel has steps: dataset (grouped by module) → measure → group by (0–2) → date
    field + interval → filters → chart type → name.
  - The right side is a live `ReportCard` preview, with the query debounced by 400 ms.
  - Options come only from `/catalog`.
- Save dialog: name, description, and visibility (private, team with a team picker, workspace).
- Saved tab: segmented control (Mine, Shared with me, Favourites), search, a DataTable (name, owner,
  visibility, updated, star), and row actions Open, Edit in builder, Duplicate, Rename, Delete.
  Opening a report shows a full-width `ReportCard` with the notes markers.
- An "unavailable" run shows "This report needs access to money figures." or "You no longer have
  access to this report’s data."

- [ ] **Verify:** `npm run build`. In the browser, build → save → reopen → edit → duplicate.
- [ ] **Commit** "Reports (frontend): builder and saved reports".

### Task 14: Dashboards, goals and notes (frontend)

**Files:** Create `pages/ReportDashboard.jsx`, `components/reports/{DashboardGrid.jsx,GoalCard.jsx,
GoalDialog.jsx,NoteMarkers.jsx}`, and `tabs/DashboardsTab.jsx`. Modify `App.jsx`
(`/reports/dashboards/:id`) and `OverviewTab.jsx` (goals row).

- Dashboard: a 12-column grid. Edit mode moves and resizes widgets with dnd-kit (snap to the grid)
  and offers add widget (from saved reports, or "Pin to dashboard"), remove and rename.
  - Save is debounced (PATCH with widgets).
  - A dashboard-level range and filters bar overrides widget ranges.
  - Each widget is its own `ReportCard`; one failure shows only in that widget.
  - Phones stack widgets in y,x order with no edit mode.
- Dashboards tab: list (Mine, Shared), New, Set as default (shown first).
- Goals: a row of `GoalCard`s on the Overview tab (progress bar, value/target, status badge, and
  past-periods sparkline). Managers and admins get New and Edit through `GoalDialog`, which picks
  dataset, measure, filters, target and period.
- Notes: markers on time-series charts of saved reports and widgets, with the text as a tooltip. A
  click on a date adds a note (≤200 characters). The owner or an admin deletes a note.

- [ ] **Verify:** build. In the browser, drag and resize then reload to see the layout kept; set a
  default dashboard; the 3 seeded goals show their statuses; add a note and delete it.
- [ ] **Commit** "Reports (frontend): dashboards, goals and notes".

### Task 15: Schedules, alerts, snapshots and share links (frontend)

**Files:** Create `components/reports/{ScheduleDialog.jsx,AlertDialog.jsx,ShareDialog.jsx,
AutomationsPanel.jsx}`, `pages/ReportSnapshot.jsx` and `pages/public/SharedReport.jsx`. Modify
`App.jsx` (`/reports/snapshots/:id` signed in; `/r/:token` public and lazy like
`SharedFilePage`), and the saved report and dashboard menus.

- Schedule dialog: frequency, weekday or day (1–28), hour, time zone (defaults to the browser's),
  and recipients (a tenant user multi-select).
  - The dialog warns that recipients see only what they can access.
  - It offers Pause/Resume and Run now.
- Alert dialog: a single-number query (dataset, measure, filters), condition, threshold, check
  every, cooldown, and recipients.
- Automations panel in Saved: tables of schedules and alerts (next run, last run or triggered,
  active toggle) and share links (expires, views, Revoke).
- Share dialog: 1, 7 or 30 days, with the warning "Anyone with this link can read these figures
  until it expires." and a copy button.
- Snapshot page and public shared page: read-only cards rendered from stored data. The banner
  reads "Shared report · snapshot from <date> · expires <date>". There are no drill links or
  filters, and the public page has no app chrome.
- A notification click on `report_scheduled` opens the snapshot, and `report_alert` opens the
  drill. Add both types to the notification icon/label map.

- [ ] **Verify:** build. In the browser, create a schedule and Run now → notification → snapshot.
  Trigger a seeded alert. Open the share link in a private window, revoke it, and see the 404 copy.
- [ ] **Commit** "Reports (frontend): schedules, alerts and share links".

### Task 16: End-to-end check

- [ ] Run the full backend suite. The known 4 Teams replica-set failures are acceptable; anything
  else is not.
- [ ] Run the frontend vitest suite and `npm run build`.
- [ ] Browser walk on a test copy, after seeding, as admin, manager (Alice) and user (Bob), at
  desktop and 390 px:
  - every tab;
  - one drill per tab;
  - a reverse link from Clients, Projects and a team;
  - compare "last year";
  - the currency switcher;
  - CSV download;
  - print preview;
  - builder save;
  - a dashboard drag;
  - goals;
  - a schedule run-now and its snapshot;
  - an alert;
  - a share link opened while signed out.
- [ ] Confirm that Bob never sees a money figure anywhere, including snapshots and widgets.
- [ ] Move `plans/archive/reports*.md` to `plans/archive/` and commit "Reports: archive design and
  plan".
