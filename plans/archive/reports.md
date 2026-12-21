# Reports — design

Date: 2026-12-18 · Branch: `reports` (from `main` after PR #11) · Status: draft for approval

## Intent

`/reports` is an empty placeholder. The app now holds real business data — clients, deals,
invoices and payments, projects, teams and their tasks, calendar events, documents, messages and
the audit trail — but the only way to see how things are going is to open each record. Reports is
the one place that answers "how is the business doing?" across every module, with the reporting
features people expect from HubSpot, Zoho, QuickBooks, Harvest, Asana and similar tools: curated
reports, drill-down, filters, period comparison, goals, a custom report builder, saved reports and
dashboards, exports, scheduled reports, alerts and share links.

The user asked for "all the possible features a reports page should have" and for the data from
other pages to be linked into Reports. "Linked" goes both ways here: every chart opens the
matching records on their own page, and the source pages get a way into their report.

## Goals

- One Reports area covering every module, built on a shared report engine (approach 3).
- Every number traces back to records: click a bar, slice, row or KPI card → the source page opens
  already filtered to exactly those records.
- Nobody sees through Reports anything they could not see on the source page. Role `user` never
  sees money.
- Sample data that makes every chart, goal, schedule and alert show something on first load.

## Non-goals

- Email delivery. The app has no mail sender; scheduled reports and alerts arrive as in-app
  notifications linking to a stored snapshot. Email is left open, as in Calendar and Messaging.
- Cross-tenant reporting, even for superadmin. Everything is tenant-scoped.
- External BI connectors, a public data API, SQL/query-language editing, ML forecasting.
- A server-side PDF renderer. "PDF" means a print stylesheet + the browser's Save as PDF.

## Anti-goals (a failure even if it works)

- A chart that leaks: money to role `user`, a private team's tasks, a document the viewer can't
  open, or a private message's existence. Access is enforced on the server, per dataset, not by
  hiding UI.
- Summing different currencies into one number (a known deferred minor on Clients; Reports must
  not repeat it).
- Per-person surveillance of private communication: Messaging reports are counts only, never
  content, never "messages sent per person".
- A heavy page: Reports must not slow other pages; queries are bounded (range cap, group cap,
  `maxTimeMS`).

## Constraints

- Stack as the rest of the app: Express 4 + Mongoose + Joi + node:test (ES modules) on the
  backend; React 18 + Vite, shadcn/radix, the shared TanStack `DataTable`, recharts via
  `components/ui/chart.jsx`, dnd-kit, luxon, sonner, vitest on the frontend.
- Local MongoDB is standalone: no transactions.
- Roles: `superadmin`, `admin`, `manager`, `user`. Each module's existing access helpers are the
  source of truth for "what can this viewer see" (clients `services/clients/access.js`, projects
  `projectFilter`, calendar `accessFilter`, documents access, teams visibility). Reports reuses
  them; it never re-implements a module's access rule.
- Money rule: datasets/measures marked `money` are refused for role `user` (403 on direct query,
  absent from the catalog the frontend receives).
- Times are bucketed in the viewer's time zone (calendar prefs zone, falling back to the
  browser's). Range cap 400 days (matches calendar analytics `MAX_ANALYTICS_DAYS`), compare
  period doubles the scanned span.
- Never seed, test or drop against the default `MONGO_URI` database. Tests use the suffixed test
  DB like every other suite.

## Approaches considered

1. **Hand-written report code per module** — fastest to good-looking charts, but the builder,
   dashboard widgets, goals and alerts would each need per-module code: roughly three times the
   work, and access rules copied in many places.
2. **One generic engine for everything** — a catalog of datasets/measures/dimensions answers every
   chart. Access and money live in one place. Some reports don't fit a group-by (invoice ageing,
   stage conversion, team workload) and would be forced into it badly.
3. **Engine + hand-built special reports (chosen)** — the engine answers every ordinary chart and
   powers builder, widgets, goals and alerts; a small set of "special" reports are hand-written
   functions registered in the same catalog, with the same access checks and drill links. Calendar
   reuses `services/analytics.service.js#getAnalytics` instead of rewriting it.

The user chose approach 3.

## Phasing

Both phases land on branch `reports`, in this order. Phase 1 is shippable on its own.

- **Phase 1:** engine + catalog, curated report tabs, drill-down links (both directions), filters,
  period compare, CSV/print export, sample data.
- **Phase 2:** custom report builder, saved reports, dashboards with widgets, goals, scheduled
  reports, alerts, share links, chart notes.

---

## The engine (backend `services/reports/`)

### Catalog

A registry of **datasets**. Each dataset declares:

- `key`, `label`, `module` (for grouping in the UI) and `roles` allowed (default all four).
- `source(user)` → `{ model, match }`: the Mongoose model and the base `$match` built from the
  module's own access helper, always including `tenantId` and excluding trashed/deleted rows the
  source page also hides.
- `dateFields`: which dates the dataset can be bucketed and ranged on (e.g. invoices: `issueDate`,
  `dueDate`; payments: `paidAt`), with one default.
- `dimensions`: groupable fields, each `{ key, label, kind: enum|ref|tag|bool|date, path }`.
  `ref` dimensions resolve ids to names (client, owner, team, project) after grouping.
- `measures`: `{ key, label, op: count|sum|avg|min|max|distinct, path?, money?: true,
  format: number|money|percent|duration }`. A money measure is also grouped by currency
  automatically (see Currency).
- `filters`: which dimensions can be filtered on, plus free filters (`ownerId`, `teamId`,
  `clientId`, `tags`, `currency`, `status`).
- `drill(row, query)` → an in-app path that opens the source page filtered to the records behind
  that row (see Drill-down).
- `money: true` on the dataset itself when every measure is money (payments, invoices).

**Special reports** are entries with `kind: 'special'` and a `run({ user, range, filters, zone })`
function. They share the catalog's role/money gating and return rows plus drill links in the same
shape, so the frontend draws them with the same components.

### Query shape

`POST /api/reports/query` (Joi-validated):

```
{ dataset, measure, groupBy: [dim?, dim?] (0–2), dateField?, interval?: day|week|month|quarter|year,
  range: { from, to } | { preset }, compare?: 'previous'|'year', filters: {…}, sort?, limit? (≤50),
  zone }
```

Response: `{ rows: [{ keys, value, currency?, previous?, change?, drill }], totals, previousTotals?,
truncated, currencyBreakdown?, meta: { measure, format, dims } }`.

Rules:

- Group cap 50 per dimension; the rest collapse into an "Other" row (not drillable to a single
  value, drills to the unfiltered set instead).
- Time series fill empty buckets with 0 so lines don't skip.
- `compare: 'previous'` = the same length immediately before; `'year'` = same dates last year.
  `change` is a percentage; `null` when the previous value is 0.
- Every aggregate runs with `maxTimeMS` (5 s) and returns 422 with a readable message on timeout.
- `GET /api/reports/catalog` returns the datasets the viewer may use (money stripped for `user`),
  so the frontend never hard-codes field lists.

### Currency

Money is never summed across currencies. A money measure groups by currency in addition to the
chosen dimensions. The UI shows one currency at a time with a currency switcher (default: the
currency with the most value in the range), plus a small "also in EUR, GBP" note listing the
others. KPI cards do the same. No exchange-rate conversion.

### Access summary

| Dataset group | Who | Notes |
|---|---|---|
| Clients (count, status, source, tier, health, last contact) | all | role `user` scoped by clients access helper; health uses the money-free score for `user` |
| Deals, invoices, payments, revenue, forecast | admin, superadmin, manager | money; manager scoped as on Clients |
| Projects (status, category, priority, due/overdue, completed) | all | `projectFilter` |
| Project budget / spent | admin, superadmin, manager | money |
| Teams: tasks, completion, workload, goals | all | only teams the viewer can see (private/restricted rules) |
| Calendar | roles allowed on calendar analytics (`EDITORS`) | reuses `getAnalytics` |
| Documents: uploads, storage, activity, share links | all | only items the viewer can open |
| Messaging: volume per day, conversation types, moderation reports | admin, superadmin | counts only, no content, no per-person counts |
| Activity (audit trail): actions per day, by category, by user, failures | admin, superadmin | same as the Audit trail page |

### Datasets (phase 1 list)

- `clients` — count by status, tier, source, owner, team, tag, sentiment, health band; date
  `createdAt`.
- `clientLifecycle` (special) — new vs. lost (status changed to churned/lost) vs. reactivated per
  interval; net change.
- `clientHealth` (special) — distribution by band, at-risk list, "no contact in N days" list
  (N = 30 default, filter 14/30/60/90).
- `deals` — count, sum value, avg value by stage, owner, client, source; dates `createdAt`,
  `closedAt`, `expectedCloseAt`. Money.
- `pipelineFunnel` (special) — open value per stage, stage-to-stage conversion, win rate
  (won ÷ (won + lost) closed in range), average sales cycle (`createdAt`→`closedAt` of won deals),
  lost reasons breakdown.
- `forecast` (special) — weighted value (value × probability, rounded per deal as Clients does) by
  expected close month for the next 6 months; deals without `expectedCloseAt` shown as "No date".
- `invoices` — count, sum total by status, client, currency; dates `issueDate`, `dueDate`. Money.
- `invoiceAgeing` (special) — outstanding by bucket: not yet due, 1–30, 31–60, 61–90, 90+ days
  overdue, using the Clients overdue rule (`due + 24h <= now`). Money.
- `payments` — sum amount by month, method, client; date `paidAt`. Money. (This is "revenue
  collected".)
- `revenueSummary` (special) — invoiced vs. collected per interval, outstanding at end of each
  interval, average days to pay, top 10 clients by revenue in range and by lifetime value. Money.
- `projects` — count by status, category, priority, client, owner; dates `createdAt`, `dueDate`,
  `completedAt`; overdue (= not completed, due before now).
- `projectBudget` (special) — per project: budget, spent, invoiced to the linked client in range,
  % of budget used, over-budget flag. Money.
- `teamTasks` — count by status, priority, team, assignee; completed per interval (from
  `TeamActivity` `task.completed` like `services/teams/work.js`); overdue; blocked.
- `teamWorkload` (special) — per person: open, overdue, blocked, completed in range, availability,
  across the teams the viewer can see. Reuses the teams work aggregation.
- `calendar` (special) — wraps `getAnalytics`: events per week, by weekday, by category, fill rate,
  resource use. Drill → `/calendar` at that date / Calendar insights.
- `documents` — items by type and folder, storage bytes by type, uploads per interval; `docActivity`
  — views/downloads/versions per interval, top 10 viewed; active share links count.
- `messages` (admin) — messages per day, by conversation type (direct/group/channel), active
  conversations; `messageReports` — moderation reports by status/reason.
- `audit` (admin) — actions per day, by category, by status, top users.

The implementer may add measures the source data obviously supports; datasets beyond this list
need a design note.

### Drill-down

Each `drill` returns an in-app path to the source page with URL filters. Source pages read table
filters from the URL already via `DataTable`'s `readTableUrlState` (e.g. `/clients?tier=strategic`).
Phase 1 includes the work to make each target page accept the filters Reports needs, where it
doesn't today:

- `/clients` — status, tier, source, owner, team, tag, health band, `noContactDays`.
- `/clients/pipeline` — stage, owner, client, closed range, won/lost.
- `/clients/invoices` — status, client, currency, overdue bucket, issue/due range.
- `/projects` — status, category, priority, client, overdue, due range.
- `/teams/:id?tab=work` — status, assignee, overdue.
- `/calendar?date=…&view=week` and `/calendar/insights?range=…`.
- `/documents` — type, folder, `doc=` for top items.
- `/audit-trail` — category, status, user, date range.
- `/message-reports` — status, reason.

A drill that can't be expressed as a filter opens the closest page plus a toast explaining what
filter could not be applied. Never a dead link.

**Reverse links (into Reports):** a "Reports" button or menu item on Clients, Pipeline, Invoices,
Projects, a team's Work tab and Calendar insights, opening the matching Reports tab with the same
filters (e.g. a client profile's Overview gets "See in Reports" → `/reports?tab=revenue&client=…`).
The Dashboard placeholder is not part of this work.

---

## The Reports page (frontend)

Route `/reports` replaces the placeholder (remove `reports` from `temporaryPages`). Lazy-loaded
like the other pages. Header title "Reports".

```
┌ Reports ─────────────────────────────────────────── [Export ▾] [Print] ┐
│ [This quarter ▾]  [Compare: previous period ◉]  Owner ▾ Team ▾ Client ▾ Tag ▾ Currency ▾  [Reset] │
│ Overview | Revenue | Pipeline | Clients | Projects | Teams | Calendar | Documents | Messaging | Activity │
├─────────────────────────────────────────────────────────────────────────┤
│ [KPI] [KPI] [KPI] [KPI]   ← value, Δ vs previous, sparkline, click → drill │
│ ┌ chart ───────────────┐ ┌ chart ───────────────┐                        │
│ │                      │ │                      │  ⋯ menu: CSV, view data, pin to dashboard (P2) │
│ └──────────────────────┘ └──────────────────────┘                        │
│ ┌ table (DataTable) ─────────────────────────────────────────────────────┐ │
└─────────────────────────────────────────────────────────────────────────┘
```

- **Tabs** via `?tab=`; only tabs the viewer may see are shown (Messaging and Activity admin-only;
  Calendar per calendar roles). Role `user` sees Overview, Clients, Projects, Teams, Calendar (if
  allowed), Documents — with no money anywhere.
- **Filter bar** state lives in the URL (shareable links, back button works). Range presets: today,
  last 7/30/90 days, this/last month, this/last quarter, this/last year, year to date, custom.
  Compare: off, previous period, same period last year. Filters not relevant to the tab are
  disabled with a tooltip, not hidden.
- **Overview tab:** KPI cards — revenue collected, outstanding, overdue amount, win rate, new
  clients, at-risk clients, active projects, overdue projects, tasks completed, events held (money
  cards absent for `user`). Each: value, change vs. comparison, a sparkline, drill on click. Below:
  revenue vs. invoiced line, pipeline by stage, projects by status, task completion trend.
- **Each tab** shows the datasets listed above as charts (bar, stacked bar, line, area, donut,
  funnel, table) with a sensible default type; a chart's menu offers: switch chart type (where it
  makes sense), view as table, download CSV, and (phase 2) pin to dashboard / save as report.
- **Every chart:** loading skeleton, empty state ("Nothing in this range" + link to change range),
  error state with retry, accessible table alternative ("View data"), tooltip with value and
  change, legend toggles series. Colours from the chart theme tokens.
- **Export:** CSV per chart (client-side from the rows already loaded, with a header line naming
  range and filters); "Export all" CSV zip is not needed — Export ▾ offers CSV of the current tab's
  tables. **Print** uses a print stylesheet: filter summary at the top, one chart per block, no
  navigation (Clients already has print CSS in `index.css` to follow).
- **Responsive:** at phone width tabs scroll horizontally, KPI cards 2 per row, charts full width;
  no sideways page overflow.

---

## Phase 2

### Custom report builder — `/reports/builder`

Step panel on the left, live preview on the right: pick dataset → measure → up to two group-bys →
date field + interval → filters → chart type (bar, stacked bar, line, area, donut, table, single
number) → name. Uses `GET /catalog` so it can only offer what the viewer may see. Live preview
calls `/query` (debounced). "Save" creates a saved report.

### Saved reports

Model `SavedReport`: `tenantId`, `ownerId`, `name`, `description`, `config` (the query minus the
absolute range, plus `rangePreset` or a fixed range), `chart` type, `visibility`
(`private` | `team` with `teamId` | `tenant`), timestamps, `deletedAt`.

- A "Saved" list on the Reports page (tab or side panel): mine, shared with me, favourites
  (per-user favourite), search, duplicate, rename, delete (owner/admin).
- Opening a shared report runs it **as the viewer**: they see only what they may see; a money
  report opened by role `user` shows "This report needs access to money figures".
- Saving re-validates the config against the catalog; a dataset the owner can no longer use makes
  the report show a clear "unavailable" state, not an error.

### Dashboards — `/reports/dashboards/:id`

Model `ReportDashboard`: `tenantId`, `ownerId`, `name`, `visibility` (as saved reports), `widgets:
[{ id, savedReportId | inline config, x, y, w, h }]`, optional dashboard-level range/filters that
override widget ranges. Drag to move/resize on a 12-column grid (dnd-kit), add widget from saved
reports or "pin to dashboard" on any chart, remove, rename. A per-user default dashboard can be set
and shows first under a "Dashboards" tab. Each widget loads independently (one failure doesn't
break the dashboard). Phones show widgets stacked in order.

### Goals

Model `ReportGoal`: `tenantId`, `ownerId`, `name`, `config` (a single-number query: dataset +
measure + filters), `target`, `period` (month | quarter | year), `start`, optional `teamId` /
`ownerFilter`, `visibility`. Shown on the Overview tab and dashboards as progress bars with
"on track / behind / reached" (on track = actual ≥ target × elapsed fraction of the period) and a
history of past periods. Money goals hidden from `user`. Created by managers and admins.

### Scheduled reports

Model `ReportSchedule`: `savedReportId` or `dashboardId`, `frequency` (daily | weekly with
weekday | monthly with day 1–28), `hour` (in the owner's zone), `recipients` (tenant user ids,
including the owner), `active`, `lastRunAt`, `nextRunAt`.

- A job on the existing server tick (`server.js` `setInterval`, like clients jobs) claims due
  schedules (atomic claim with `tenantId`, like clients jobs), runs the report **once per
  recipient as that recipient**, stores a `ReportSnapshot` (`tenantId`, `scheduleId`,
  `recipientId`, `data`, `range`, `createdAt`, TTL 90 days) and sends an in-app notification
  (new type `report_scheduled`) linking to `/reports/snapshots/:id`.
- A recipient who can't see the report's dataset gets no snapshot and the owner gets one notice
  that it was skipped for them.
- Pause/resume, run now, delete. Max 20 schedules per tenant.

### Alerts

Model `ReportAlert`: a single-number query + `condition` (above | below | change by % vs. previous
period), `threshold`, `checkEvery` (hour | day), `recipients`, `cooldown` (default 24 h),
`lastTriggeredAt`, `active`. Checked on the server tick; evaluated **as the alert's owner**;
notifies recipients who may see the dataset (new type `report_alert`) with the value and a link to
the drill. Examples seeded: "Overdue invoices above 10,000 USD", "Win rate below 30% this quarter",
"No new clients in 14 days".

### Share links

Admin/manager can create a read-only link to a saved report or dashboard: `ReportShareLink`
(`token` random 32 bytes, `tenantId`, target, `createdBy`, `expiresAt` required — 1/7/30 days,
`revokedAt`, view count). The public page `/r/:token` (like the documents shared-file page) shows
a **frozen snapshot taken at creation, computed as the creator**, with a banner "Shared report ·
snapshot from <date> · expires <date>", no drill links, no filters. Revocable from a "Shared links"
list. Creation, view and revoke are written to the audit trail. Money appears only if the creator
could see money; the share dialog warns that anyone with the link can read the figures.

### Chart notes

Users can add a short note to a date on a time-series chart of a saved report or dashboard widget
(e.g. "Price change", "Holiday"): `ReportNote` (`tenantId`, `savedReportId`, `date`, `text` ≤200,
`createdBy`). Notes show as markers with a tooltip; owner/admin can delete.

### Audit trail

Saving/deleting reports, dashboards, goals, schedules, alerts and share links writes audit entries
(category per `LOG_CATEGORIES`; add `reports` if categories are an enum).

---

## Sample data — `npm run seed:reports`

Runs after `npm run seed` and `npm run seed:clients`, same pattern as `scripts/seed-clients.js`
(README section, idempotent, `--reset` to remove only what it added, a test in `tests/`).

- Spreads history over the last 18 months so every range preset and "same period last year" show
  something: backdated payments, invoices in every ageing bucket, deals won/lost in each quarter
  with lost reasons, clients created and churned over time, projects completed on time / late /
  over budget, team task completions per week, calendar events, document uploads and views,
  messages per day, audit entries.
- Two currencies (USD + EUR) so the currency switcher is visible.
- Phase 2 records: 4 saved reports (private, team, tenant), 2 dashboards (one default), 3 goals
  (one reached, one on track, one behind), 2 schedules (weekly, monthly) with one past snapshot
  each, 3 alerts (one recently triggered), 1 active share link and 1 expired, chart notes.
- Never touches the default `MONGO_URI` DB from tests.

## Testing

- Backend node:test per dataset: access (role `user` gets 403 on money, private team tasks not
  counted, trashed clients excluded, other tenant excluded), bucket filling, compare maths, currency
  split, group cap + "Other", drill paths, timeouts produce 422.
- Special reports: ageing buckets on the boundary day, win rate with zero closed, forecast without
  expected dates, workload across teams.
- Phase 2: schedule claim + per-recipient run, alert cooldown, share link expiry/revoke, saved
  report opened by a user without access.
- Frontend vitest: URL ⇄ filter state, range presets in a time zone, change % formatting, CSV
  builder, drill link builder, goal on-track maths.
- Browser walk on a test copy (separate DB + ports) as admin, manager and user, at 390 px and
  desktop.

## Left to the builder

- Exact chart choice per dataset within the types listed; colour use from chart tokens.
- File layout under `services/reports/` and `components/reports/`, following the Clients split.
- Index additions needed by the aggregations (state each one in the plan).
- Wording of empty states and toasts, in the app's existing tone.

## Settled after the builder check

- **Project money currency.** Projects have no currency field. Reports treats a project's
  `budget`/`spent` as being in its linked client's currency, or USD when it has no linked client.
  No model change. `projectBudget` compares only against invoices in that same currency.
- **Client lifecycle history.** Client status changes become structured records. A new
  `ClientStatusChange` collection holds `tenantId`, `clientId`, `from`, `to`, `at` and `byId`. It is
  written wherever status changes: single and bulk edits in `services/clients/directory.js`, import
  and merge. "Lost" in `clientLifecycle` means a change to `churned`. "Reactivated" means
  `churned`/`inactive` → `active`. "New" is `createdAt`. Clients that existed before this change
  have no churn history. The chart says "history starts <date of first record>", and the seed
  writes 18 months of backdated changes.
- **Team task source of truth.** Task state counts: `TeamTask.status`, `completedAt` and `dueAt`.
  "Completed in range" means `completedAt` is in range and the status is still `completed`, so a
  reopened task drops out. "Blocked" means status `blocked`. "Overdue" means not completed and
  `dueAt < now`. This matches what the team's Work tab lists, so drill-down agrees with the count.
  `TeamActivity` is not used for counts.
- **Scale.** Live aggregation with indexes, with no pre-rolled counters. The plan names each index.
  If a dataset can't stay under `maxTimeMS` at seed volume ×10, it gets a counter in a follow-up.
- **Time zone for jobs.** Users have no stored zone. Schedules and alerts store their own
  `timeZone`, captured from the browser when created and editable in the form. The Reports page
  uses the browser's zone.
- **Team visibility** on saved reports, dashboards and goals uses Teams membership (current, not
  left). A user in several teams sees items shared with any of them.
- **Audit category `reports`** is added to `LOG_CATEGORIES`, and it shows up in the Audit trail
  page's category filter and in the Activity tab.
- **Share links whose creator loses access** stop working when the creator is deactivated or
  deleted, or loses the role that may create links. Otherwise they work until they expire or are
  revoked.

## Calls I made (for the user to check)

- Scheduled reports and alerts notify in-app only (no email exists).
- Share links are snapshots, not live, expire within 30 days, and only admins/managers can make them.
- Messaging reports are admin-only counts with no per-person breakdown.
- Activity (audit) reports are admin-only, matching the Audit trail page.
- No currency conversion; money is shown one currency at a time.
- The Dashboard page stays a placeholder; Reports dashboards live under `/reports`.
