# Reports: decisions and follow-ups

Design: `reports.md`. Plan: `reports-plan.md`. Branch `reports`, finished 2026-12-21.

## Before going live

- The production web server must send `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex, nofollow` for `/r/*` (shared report pages). In development Vite does it.
- `REMINDERS=off` also stops report schedules and alerts.
- The existing public share route of Documents logs its token unmasked (older code, not part of this work).

## Known limits

- An alert can't watch the win rate or a moving 14-day window.
- The builder doesn't warn about unsaved changes on the browser's Back button.
- A chart widget one row high scrolls. Print a dashboard with its Print button, not Ctrl+P.
- No email: snapshots and alerts arrive as in-app notifications.
- A two-way report with more than 50 combinations folds small parts into "Other"; the link on a group's name still opens all of its records.
- "Run now" while a failed scheduled run is waiting for its retry can give one person two copies.
- Two people with the same name can't be told apart in the Workload table.
- Not tested: real print dialogs, browsers other than Edge, 10 times the sample data.
- Clients pipeline page: the Won column can cover the Lost column at 1280 px. Older than this branch (f47d1858).

## Decisions made while building

- Ruling A: T5 seed test runs every catalog entry as an admin of the seeded tenant — role-gated entries (messages, audit, calendar) are otherwise 403 — cost if wrong: none.
- Ruling B: the `health` drill param uses the Clients health band names exactly as services/clients/health.js names them; i.e. healthy|attention|at_risk (plan said "risk") — cost if wrong: one mapping.
- Ruling C: filters not in an entry's list are ignored, not 422 — global filter bar sends them on every tab; FilterBar disables irrelevant ones — cost if wrong: a typo in a filter silently does nothing.
- Ruling D: special rows flat {stage|bucket|month,label,value,values,count,drill}; value = selected currency (filters.currency or largest), meta.currency/currencies — cost if wrong: frontend adapter.
- Ruling E: no deal stage history → lost deal counts as reaching `lead` only in funnel conversion — cost if wrong: understated mid-stage conversion.
- Ruling F: funnel cohort = deals created in range; winRate/cycle/avg = closed in range. Forecast = this month + next 5 + "No date". Ageing = status sent with balance>0 (only unpaid non-draft status). clientHealth excludes churned, atRisk ≤20, noContact ≤50, noContactDays ∈{14,30,60,90} else 422.
- Ruling G: Overview "Overdue" KPI drills to /clients/invoices?status=overdue — Task 8 accepts status=overdue as "any overdue ageing bucket" — cost if wrong: one alias.
- Ruling H: seed test DB suffix `_reports_seed_test` (not `_reports_test`) — the two test files would drop each other's DB in a full run; follows `_clients_seed_test` — cost if wrong: none.
- Ruling I: the default-DB refusal binds the tests only; the seed:reports CLI targets MONGO_URI like seed:clients, because the user runs it on their own dev DB — cost if wrong: none (user-invoked).
- Ruling J: accept T7 deviations — "(number)" items as KPI tiles per tab; Teams "open/overdue/blocked by team" → "Tasks by team and status" (created in range) + "Overdue by team" (no as-of field for tasks); clients by status/tier/source count clients added in range (described on card); docs views/downloads as two cards; availability uses teams shared Status badge — cost if wrong: card rework in T16 walk.
- Ruling K: Reports links carry marker `from=reports` (added on the frontend when the link is rendered); drill parsing, chip and toast run only with it. Params with a matching table column are mapped onto that column's own filter value (id→name) in the URL; params with no column stay in the URL and pre-filter rows. Without the marker, pages behave exactly as before Task 8. — why: existing params share names with drill params, only a marker separates them reliably — cost if wrong: hand-made links lacking the marker show no chip.
- Ruling K amended: marker is `via=reports` — `from` is already a date param on /audit-trail. Saved views drop health/noContactDays/team. Documents drill type kept as reportType.
- Ruling L: drill mapping runs once per arrival — after it, the address holds an "applied" marker and table-column keys belong to the table; drill-only params get names no table column uses — cost if wrong: one marker value.
- Ruling M: admins edit/delete any item THEY CAN SEE (own, tenant, their teams); others' private items and other teams' items are 404 for every verb, admins included — why: "can't see → 404" is the stricter rule, an admin can't find such an item in the app anyway — cost if wrong: an admin can't clean up a private report; one condition to relax.
- Ruling N: a visible saved-report widget the viewer can't run for money keeps its name on the dashboard, and /run returns unavailable — the report itself is already visible to them in lists; no figures — cost if wrong: one branch.
- Ruling O (T10): a schedule's owner naming recipients is itself the sharing act — a recipient gets the snapshot even if the saved report is private, but figures are always computed as that recipient and only if their role may see the dataset; the owner must still be able to see the report at run time. — why: plan's only recipient gate is dataset access — cost if wrong: one added canSeeShared check.
- Ruling P (T10): missed runs after downtime fire once, then nextRunAt moves past now; inactive owner → schedule/alert is paused (active=false) at claim; inactive recipients are skipped silently. — cost if wrong: small.
- Ruling Q (T10): any role may create schedules/alerts on what they can see and access (only goals are manager+); edit/delete owner or tenant admin; schedules and alerts are listed to owner and admins only. — why: brief restricts only goals — cost if wrong: one requireRole.
- Ruling R: goals use the token role like the whole app (≤15 min lag) and already delivered report_alert notices keep their text (sent while the person had access) — cost if wrong: per-request role lookup / notice redaction.
- Ruling S: GET /goals returns current only (no history); history comes from GET /goals/:id. Changes the brief's list shape — why: 6 periods × 100 goals on one page load exhausts the pool — cost if wrong: Task 14 fetches history per opened goal.
- Ruling T (T11): besides the brief's cases, a link is also 404 when its report/dashboard is deleted, the workspace is inactive, or the creator can no longer access the data; same message for all, unknown tokens included. Public payload carries no drill links, record ids, tenant/user ids or emails. — why: anonymous readers; deleting a report should end its links — cost if wrong: one condition to drop.
- Ruling U (T11): a link list never shows other people's link to admins beyond title/creator/dates/views/status; admins may revoke any link of the tenant (brief), without reading its data; the token is returned to its creator only. — why: matches Ruling M — cost if wrong: one field.
- Ruling V (T11): losing row-level access (a team, project or folder) does NOT close a link — the snapshot is frozen as the creator saw it, like a file they exported; role, dataset and report access do close it — cost if wrong: an extra per-dataset check on open.
- Ruling W (T11): keep the 25-live-links cap; revoking drops the stored snapshot data. Share dialog (T15) must warn about money AND that names of people/clients are visible.
- Ruling X (T12): accept the two substituted seed alerts ("Fewer than 3 deals won this quarter", "No new clients in 30 days") — alerts take one dataset number and a preset range, so win rate and 14 days are not expressible; TELL THE USER at the end: the design's example "win rate below 30%" alert isn't possible yet — cost if wrong: a ratio measure + a last14 preset. Alice = Manager User.
- Ruling Y (T13): an opened saved report uses its own range, comparison and filters until the reader explicitly sets one in the bar; what is in effect is shown.
- Ruling Z (T13): /catalog gains per-entry `filters` with label, kind and options (small backend addition) — the design promises a filters step.
- Ruling AA: design says "pin to dashboard on any chart" → after this round, extra Task 13b adds a persisted `view` presentation key + shared presentation module so the 15 custom-column cards can be saved, pinned, scheduled and shared. The 4 `_asOf` cards stay unsaveable unless 13b finds a cheap safe way. Before T14, because widgets depend on it. — cost if wrong: one extra task.
- Ruling AB (T13): every saved filter in effect is shown as a chip on the opened report and the reader can clear it for their view only (a `none` value in the URL, like compare=none); choosing "All …" in the bar does the same.
- Ruling AC (13b): public payload is field-level per view — a share carries only what its card draws.
- Ruling AD (T14): dashboard PATCH gets an optional expected version → 409 when changed elsewhere, so two tabs (or a pin) can't overwrite each other — small backend addition — cost if wrong: one field.
- Ruling AE (T14): notes exist only on widgets that point at a saved report (ReportNote needs savedReportId). Goal history per card comes from GET /goals/:id (Ruling S).
- Ruling AF: name+config are hidden on dashboards when the viewer can't run the report, even though GET /saved still lists them — cost if wrong: one check. Check the GET /saved listing for the same question in the final review.
- Ruling AG (T15): the stored picker is offered only where the payload really holds each currency; otherwise "Also in EUR" stays as text. Payload is not widened for it — cost if wrong: a follow-up to store per-currency results.
- Ruling AH (final wave): a drill must open the same records as the figure, or say in a toast what couldn't be applied; brief final-fix-brief.md holds the ONE wave (review issues 1-8 + walk F1-F6 + selected minors) — cost if wrong: some drill parameters to remove.
- Ruling AI: the two Important residuals of the re-review (I1 alert link currency, I2 Overview win rate/currency note) fixed by the controller test-first, without a further review — both are a few lines — cost if wrong: a wrong link or note, revert one commit.

## Deferred minor items

Items the final fix round settled (forecast, "Other", ignored filters in CSV, saved list, test leftovers) are left out.

- Task 2: revenueSummary/topLifetime/openingBalance $lookup before payment-date prefilter (sales.js:876-917)
- Task 2: labels/fail/round duplicated across datasets; make datasets/shared.js
- Task 2: zone validated only in Joi; runQuery callers (jobs, saved) bypass
- Task 2: ageing overdue rule re-implemented in Mongo; no parity test vs isOverdue
- Task 2: no cross-tenant test for sales datasets; catalog test omits money specials; 399/400 test flake at UTC midnight; ok-special persists in catalog
- Task 2: import fails if ClientStatusChange.insertMany throws after clients saved (admin.js:131)
- Task 2: swing (clients.js:426) uses |prev| denominator vs engine changeOf
- Task 2: clientHealth bounded in time not rows (loads all non-churned clients); joins cost at ~125x seed
- Task 3: visibleWorkTeamIds re-implements teamContext lookup (needs parity test); runs per cell query
- Task 3: projectBudget.totals byCurrency=budget vs value=spent; invoiced per client repeats across that client's projects (no meta note)
- Task 3: projectFields/tasksOf default now=new Date() instead of engine now
- Task 3: no tests for project client drill (id + text), teamTasks drill with team+assignee/overdue, teamWorkload as admin / invalid team id; confirm Outsider is another tenant
- Task 3: engine.js keeps private fail/oid/round beside shared.js
- Task 3: projects join loads full client doc; alice0Has misnamed; teams/work.js:31 pipeline lookup needs Mongo>=5 (local 8.2.2)
- Task 4: visibleCache WeakMap TTL meaningless per-request; loadVisible reads all DocItems; overview lone from/to silently ignored; `channel` label never occurs; snapshot KPIs spark [] (frontend: no sparkline); $addToSet array size at huge volume
- Task 4: messages $in cost grows with group-chat count; long-term store conversationType on Message
- Task 5: audit + doc activity TTL (1y) prunes oldest ~6 months of seeded history in a long-lived dev DB (documented)
- Task 5: alreadySeeded checks only the Client registry row (crashed partial run reports seeded; fix = --reset); status backfill ignores real UI history; purging first sample client rebuilds the whole sample
- Task 6: client picker loads all clients unsearchable; pivot splits on " · "; custom from>to not validated client-side; Gate span focusable without role; pickers no refetch; exportAll multiple downloads may be blocked
- Task 6: CSV filters header lists ignored filters; split pivot rows drop previous/change
- Task 7: Outstanding tile drills to ?status=sent (narrower than value); calendar weekday/category/resource cards have no drill
- Task 7: projectBudget card description wording + Invoiced column note; 3 separate clientHealth calls; unused chart="number" branch; ReportList indentation
- Task 8: deactivated assignee treated unknown (promoted to fix round 1); no node test for assignee; Pipeline DnD uses full stages; Documents chip shows in views where drill not applied, folder drill direct children only; Clients loader forever if load fails with drill (promoted to fix round 1); hook/page wiring untested
- Task 8: a table-picked filter keeps the chip on after the drill-only filter is gone; hand-edited bad drill-only param in applied form is never patched out
- Task 9: orphan favorites/notes after soft delete; repeated team lookups per dashboard GET
- Task 9: dead `void secret` and misleading comment in reports.library.test.js
- Task 10: no per-tenant alert cap, lists stop at 100 silently, split jobs.js, 4 MB cut untested
- Task 10: names() User.find without tenantId in library.js
- Task 11: no-audit-after-revoke assertion; `~n`-shaped tag values can merge (remap at creation only); flat special-row email label blank, not "Hidden"; canSeeShared per link in list (cache team ids); inactive-workspace list call untested + stale comment; parallel creates can pass the cap slightly
- Task 12: guard the "above 10,000 USD" notice; reset leaves notifications sent later by seeded schedules/alerts; create-then-register gaps (trial goals); dedupe recipients when no manager; copied alert wording/money(); seedLibrary size; reset test needs try/finally; README "hold on any day" → on track can turn behind within days
- Task 13: ReportBuilder.jsx size; useBlocker absent so Back is unguarded (tell user); currency list hardcoded as in FilterBar
- Task 13: FilterBar CURRENCIES duplicates the catalog's; dead FILTERS_BY_TAB.saved; no test of a special report with compare
- Task 13: off keys not saved in the report show a spurious "Changed" (hand-edited URL); weak omit assertion in library test
- Task 14: h 1 chart widget scrolls; GET /saved lists name/config of reports the viewer can't run; no component tests; Ctrl+P best effort
- Two stored-card cases have no test: a curated view saved as another chart type, and one saved as a number.
- The sample alert notice in `seed-reports.js` links without `via=reports`, so its page opens unfiltered.
