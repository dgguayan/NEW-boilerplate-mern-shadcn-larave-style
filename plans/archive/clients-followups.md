# Clients — rulings and deferred minors

Collected from the build ledger on 2026-12-18 (branch Clients-&-Reports, head 9d5390a7). Items fixed in the final review wave are marked there; the rest are open.

## Rulings made during the build

- Ruling 1: T2 adds `client_owner` to NOTIFICATION_TYPES; T3 adds the other four — T2 needs it to notify — cost if wrong: trivial.
- Ruling 2: T5 adds the `clientId`/`clientIds` fields to Project, DocItem, CalendarEvent models (fields only) so merge can relink them; T6 adds validators/services/endpoints/indexes for them — merge needs fields to exist — cost if wrong: small overlap.
- Ruling 3: keep — spec silent, harmless); DEAL_STAGE_LIST duplicated in model vs money.js (minor, leave).
- Ruling 4: keep, consistent with "edit a client" — cost if wrong: loosen one check
- Ruling 5: refuse void when payments exist (409) — simplest consistent with "paid/void final" and LTV = sum of payments — cost if wrong: add a refund/write-off flow later. Also asked: lostReason re-validate after merge (minor, same code).
- Ruling 6: ignore unknown columns (report ignoredColumns), case-insensitive enums, prefix https:// on bare domains — tolerant server for CSV — cost if wrong: small.
- Ruling 7: import dates accept trimmed ISO only, not "03/01/2026" — ambiguous day/month order; row error shows it — cost if wrong: add a date-format choice in the import dialog (T11).
- Ruling 8: merge permanently deletes the source (backend T5, reviewed) although the T11 brief said "trashes" — spec (clients.md:99) is silent on the source's fate; the UI states it cannot be undone and everything moves to the survivor first — cost if wrong: a mistaken merge can't be undone; switch to trash later is a one-line backend change.
- Ruling 9: a client with any non-draft invoice is never purged — the 30-day job skips it and admin purge returns 409 with a clear message; it stays in trash (restorable) — the spec says money is stored as real records and Reports builds on them — cost if wrong: such clients accumulate in trash; relaxing later is a one-line change.
- Ruling 10: final-review minor 10 (invoice row actions shown to non-owner managers, 403 toasted) parked — server enforces; fixing needs per-row edit rights in the invoice list response — cost if wrong: a confusing 403 toast for non-owner managers.

## Fixed in the final review wave (9d5390a7)

- Deal amounts hidden from role user in the timeline; health score recomputed without the invoices factor for role user; overdue notices go to a money-visible user; overdue starts after the due day ends; clients with invoices are never purged; status/owner changes logged; per-deal weighted rounding; zero-cent payments rejected; tenantId on follow-up writes; un-archiving a primary contact; unlinking a project clears its client name.

## Deferred minors (open)

- Task 2: minor (deferred): bulk addTag can exceed 20-tag limit (updateMany w/o validators)
- Task 2: minor (deferred): bulk owner notifications awaited serially (≤200)
- Task 2: minor (deferred): create/list scan all names for looseKey (O(n), no pagination)
- Task 2: minor (deferred): test Project insert uses .catch fallback to raw insert
- Task 2: minor (deferred): untested: cross-tenant owner/team 422, bulk owner notify, audit for create/trash/bulk
- Task 2: minor (deferred): createSchema re-declares ownerId/teamId non-nullable over spread
- Task 2: minor (deferred): purge/bulk tenant scoping not re-verified in fix review — final review check
- Task 3: minor (deferred): unarchive/patch isPrimary on archived contact can leave two primaries (people.js:238) — final review should fix; carry to T5 merge (single-primary)
- Task 3: minor (deferred): concurrent primary adds racy (no txn); isPrimary:false on only primary silently undone
- Task 3: minor (deferred): lastContactAt bump duplicated people.js:292/320; myTasks unbounded
- Task 3: minor (deferred): test gaps: edit-mention notify, assignee toggle-only, admin delete system entry, contact delete clears contactIds
- Task 4: minor (deferred): void-vs-pay race tested only sequentially
- Task 4: minor (deferred): deal order not reindexed; createDeal order racy
- Task 4: minor (deferred): invoice projectId not tenant-checked (T6 should validate when projects link)
- Task 4: minor (deferred): paidThisYear uses server-local year; listInvoices unpaginated incl. trashed clients
- Task 4: minor (deferred): test noise: stale comment ~528, exact float compare, base2 name, numbering depends on current year
- Task 4: minor (deferred): createDeal lost check uses !lostReason (whitespace passes) vs trimmed on update
- Task 5: minor (deferred): in-file duplicate detection only exact nameKey (not loose/domain)
- Task 5: minor (deferred): merge response returns unfiltered custom (hidden values leak); merge copies hidden custom values
- Task 5: minor (deferred): moved.documents undercounts; PUT /clients/fields and /clients/bulk under 10kb body cap (413)
- Task 5: minor (deferred): field type change leaves old-typed values; 30-field limit checked twice; no test merge with trashed client
- Task 5: minor (deferred): Number() coercion accepts hex like 0x1A
- Task 6: minor (deferred): first job run notifies whole overdue backlog
- Task 6: minor (deferred): due-today window is UTC day
- Task 6: minor (deferred): can't detach doc from trashed client; project client text edits can desync link
- Task 6: minor (deferred): health projects factor counts projects user role can't see
- Task 6: minor (deferred): clientDocuments filters capped listItems (truncation dropped); events 90-day/50 no paging
- Task 7: minor (deferred): no lastContactAt-vs-timeline assertion; teamId unexercised; payment methods cash/other unused; tests 2-5 depend on test 1; link reset clears hand-made links (README could say)
- Task 8: minor (deferred): Outstanding card sums mixed currencies as USD; Enter during duplicate warning re-409s; sortFn vs sortingFn (inherited from Teams); nested button in DropdownMenuItem; getClient no abort; Metric duplicated from Teams
- Task 9: minor (deferred, final-review candidates): EditEntryDialog no busy guard (double submit); editing drops mentions of users not in members list; cross-tab data copies don't refresh; duplicate new field labels 422 without row hint; pin/star share prefBusy; star aria wording vs Teams; 3 metrics in 4-col grid for user role; ENTRY_ICONS exported from component file (fast refresh); chart may count payments on void invoices
- Task 10: minor (deferred): revert restores whole stages snapshot (race with second move/reload); reload during drag overwrites stages; ClientInvoices canEdit hardcoded true and client filter by name merges same-named; Metric money without currency; listClients may lack paymentTermsDays → 30-day fallback (check); InvoiceView taxRate missing shows 0%; no tests for InvoiceMenu gating / lost revert
- Task 10: minor (deferred): failed renumber save reverts locally without reload (server may diverge) — reload on failure; test tie-break by index not createdAt; renumber = one PATCH+audit per card
- Task 11: minor (deferred): unlink project keeps legacy client name (send client:"" on unlink); project form stale client text after switching to No linked client; import duplicate-column warning uses destructive alert, no try/catch on file read; merge radios lack fieldset/legend; Open calendar doesn't prefill client; no component tests for merge/import
- Task 12: minor (deferred): role user sees health score 90 but visible factor bars sum to 65 (invoices factor stripped, score not) — consider recomputing score without that factor or a note; merge dialog doesn't list likely duplicates first
