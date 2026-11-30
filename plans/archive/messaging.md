# Messaging
Request: full messaging feature (real-time 1:1 and group chat, files and voice, conversation
management, notifications and preferences, polished responsive UI, security and reliability).
Branch: `messaging-feature` (starts level with `main` at ae9c927b).

## What exists and is reused
- Auth: access JWT in `Authorization: Bearer`, refresh cookie; `authMiddleware` + `tenantMiddleware`
  give `req.user = { userId, tenantId, role, name }`. The socket handshake verifies the same token.
- Files: GridFS with magic-byte checks and server-chosen content types (`services/doc-storage.js`).
  Messaging gets its own bucket `messages` and its own type list (adds video and audio).
- Bell notifications: `notify()` in `services/notification.service.js` (used for "added to a group" and
  "new report" only, so chat traffic does not flood the bell).
- Per-user `express-rate-limit` limiters (as in `routes/documents.routes.js`), Joi validators,
  `apiResponse`, the error middleware.
- UI: shadcn/radix components in `frontend/src/components/ui`, sonner toasts, the sidebar nav, the
  Settings tabs, lazy-loaded pages in `App.jsx`.

## Design
### Data (MongoDB, every document carries `tenantId`; no cross-workspace access)
- `Conversation`: type `direct|group`, `directKey` (sorted pair, unique per tenant, so a pair has one
  chat), group `name`, `photoFileId`, `createdBy`, `seq` (last message number), `lastMessage` summary,
  `lastMessageAt`.
- `ConversationMember` (one per person per chat): `role admin|member`, `joinedSeq`, `leftSeq`
  (null while a member), `lastDeliveredSeq`, `lastReadSeq`, `pinnedAt`, `archivedAt`, `mutedUntil`,
  `clearedSeq` ("delete chat for me").
- `Message`: `seq`, `senderId`, `clientId` (unique per sender per chat → a retried send never
  duplicates), `kind text|system`, `text` (≤ 4000), `attachments[]`, `replyTo` (id + snapshot),
  `forwarded`, `reactions[{ emoji, userId }]`, `editedAt`, `unsentAt`, `hiddenFor[]`.
- `MessageAttachment`: GridFS file + `kind image|video|audio|file`, name, size, type, duration,
  width/height, `status pending|attached`; pending uploads older than 24 h are removed by a job.
- `UserBlock` (blocker, blocked), `MessageReport` (reporter, message snapshot + 5 messages before it,
  reason, status open|dismissed|removed, resolver), `MessagingPrefs` (per person: sounds, browser
  notifications, message previews, show online status).

### Rules (enforced on the server)
- Anyone active in the same workspace can be messaged and added to groups. Deactivated people keep
  their history visible but cannot be messaged.
- A person reads only chats they are (or were) a member of, and only messages from `joinedSeq` to
  `leftSeq` (former members keep read-only history up to when they left). Administrators cannot read
  chats they are not in; reports give them the reported message and its context only.
- Edit: own text messages, within 15 minutes, shown as "edited". Unsend (removed for everyone): own
  messages within 24 hours, leaving "This message was unsent"; attachments are deleted. Delete for me:
  any message, any time, hides it only for that person.
- Groups: up to 256 members; the creator is an admin; admins rename, change the photo, add/remove
  members and make others admins; anyone can leave; when the last admin leaves, the longest-standing
  member becomes admin. Changes appear as system messages.
- Blocking: no direct messages either way, the blocked person cannot see the blocker's online status
  or typing, and neither can add the other to a new group. Shared groups keep working.
- Rate limits per person: 40 messages / 10 s burst cap 120 / min, uploads 30 / min, reports 10 / h,
  socket typing events throttled.
- Text is stored as plain text (control characters stripped) and always rendered as text; links are
  made clickable only for http(s).

### Real-time
- Socket.IO on the existing HTTP server (`server.js`), same CORS origins as the API, handshake token =
  the access JWT; expired token → client refreshes through the existing refresh endpoint and reconnects.
- All changes go through REST (validated, rate-limited, idempotent); the socket pushes them to each
  member's `user:<id>` room and carries typing and presence.
- Delivered = the recipient's app received it (socket ack or fetch); read = the chat was open and
  visible. DMs show sent / delivered / read; groups show "read by n" with a list.
- After a reconnect the client re-fetches the conversation list and any messages after the last
  `seq` it has, and resends queued messages with their original `clientId`.
- Limitation: presence and fan-out live in one server process. Several backend instances would need
  the Socket.IO Redis adapter (not included).

### Frontend
- `/messages` and `/messages/:conversationId` (lazy page), "Messages" in the Workspace nav with an
  unread badge. A `MessagingProvider` inside the app layout holds the socket, unread totals, sounds
  and browser notifications, so badges and alerts work on every page.
- Layout: conversation sidebar | thread | details panel; on phones one pane at a time with back
  navigation; tablets: sidebar + thread, details as a sheet.
- Drafts per chat in localStorage; older messages load on scroll-up with the scroll position kept;
  a "new messages" pill instead of jumping to the bottom while reading earlier messages.
- Emoji: built-in emoji set and picker (no new package). Reactions: quick six + picker.
- Settings › Notifications tab for messaging preferences; admin page "Message reports".

## Phases
Each phase ends green (`npm test` in backend, `npm test` + `npm run build` in frontend) and is
committed as "Messaging (backend): …" / "Messaging (frontend): …".

### Phase 1: real-time core (1:1 and groups, text)
Verified when: two accounts in separate browsers exchange messages live; reactions, replies,
forwarding, edit/unsend/delete-for-me, typing, presence and sent/delivered/read update without a
refresh; API tests prove permissions (non-member 404, other workspace 404, edit window, unsend window,
duplicate `clientId` returns the first message).
- 1.1 Backend models, service, REST routes, socket server, tests (M). Files: `backend/models/
  Conversation|ConversationMember|Message.model.js`, `services/messaging.service.js`,
  `services/messaging-realtime.js`, `routes/messages.routes.js`, `controllers/messages.controller.js`,
  `validators/messages.validators.js`, `app.js`, `server.js`, `tests/messages.api.test.js`.
  Blocked by: none.
- 1.2 Frontend provider, page, conversation list, thread, composer, new chat/group dialogs, receipts,
  typing, presence, drafts, paging, retry (L → split into provider+list, thread+composer, dialogs).
  Files: `frontend/src/api/messages.api.js`, `frontend/src/components/messages/*`,
  `frontend/src/pages/Messages.jsx`, `App.jsx`, `app-sidebar.jsx`, `site-header.jsx`, `vite.config.js`.
  Blocked by: 1.1.

### Phase 2: conversation management
Verified when: pin, archive, mute, search (people, chats, messages), group name/photo, members,
admins and leave all work and are refused for non-admins by the API.
- 2.1 Backend + tests (S). 2.2 Frontend (M). Blocked by: Phase 1.

### Phase 3: files and voice messages
Verified when: images, videos, documents and voice notes upload with progress, preview, play and
download for members only; wrong type / too big / failed upload show a clear message with retry;
a non-member gets 404 on the file URL.
- 3.1 Backend storage, range streaming, cleanup job, tests (M). 3.2 Frontend uploads, previews,
  recorder, lightbox (M). Blocked by: Phase 1.

### Phase 4: notifications, preferences, blocking and reporting
Verified when: an incoming message in a background chat shows a toast (and a browser notification
when allowed and the tab is hidden), plays a sound if on, nothing for muted chats; clicking opens the
chat; preferences save; blocking stops DMs both ways; reports reach the admin page.
- 4.1 Backend prefs, blocks, reports, notify hooks, permissions table, tests (M).
- 4.2 Frontend notifications, Settings tab, block/report UI, admin reports page (M).
  Blocked by: Phases 1-2.

### Phase 5: end-to-end check and docs
Verified when: headless Edge with two accounts (isolated DB `_messaging_e2e`, ports 5055/5176)
passes the scripted run (live messaging, groups, files, reconnect after killing the socket, mobile
390 px and tablet 820 px screenshots); README documents setup and limits; `npm run seed:messages`
adds sample chats.

## UI checklist
/messages against full-height workspace tool (own side pane + main area; Map, Calendar, Documents)
— from Documents (most recent), 3 members of 3 candidates in frontend/src/pages, read 2026-12-01.
Theme: shadcn CSS variables in index.css through Tailwind v4 token classes; no DESIGN.md; spacing on
Tailwind's 0.25rem steps (family writes gap-2 ×10, gap-1 ×6, p-2…p-4; no px literals).

- [ ] page holder — `flex h-[calc(100svh-4rem)] min-h-140 w-full min-w-0` (header is h-16) — 2 of 3
      (Map, Calendar; Documents scrolls instead) — the majority for full-height tools
- [ ] side pane — `bg-background`, `md:w-[22rem] md:shrink-0 md:border-r lg:w-96`, scrolling body
      `min-h-0 flex-1 overflow-y-auto` — MapSidebar's (the family's only fixed side pane, the mechanism)
- [ ] main area — `<main aria-label>` beside the pane — Map
- [ ] buttons — shared `Button` (`variant` ghost/outline/secondary, icons via `data-icon="inline-start"`,
      icon-only with `size="icon"` + `aria-label` + `title`) — 3 of 3
- [ ] text fields — `fieldClass` from components/admin/shared on native input/select — Documents, dialogs
- [ ] dialogs — shared ui/dialog with DialogHeader/Title/Description/Footer, `sm:max-w-md`, Cancel outline
      then primary; confirmations through `useConfirm` (map) style hook — Documents dialogs + map ConfirmDialog
- [ ] side sheets — ui/sheet for details (DetailsSheet, Logs) — the shared piece
- [ ] loading — shared `Skeleton` with `aria-busy="true"` on the wrapper — 22 files
- [ ] failures — sonner `toast.error(message from server or fallback)` for actions; inline
      `role="alert"` box (`border-destructive/30 bg-destructive/10 text-destructive`) for a failed load — 28 / 41 files
- [ ] empty states — centred icon + `text-sm font-medium` line + `text-xs text-muted-foreground` hint
      (notification bell, Documents) — the majority
- [ ] dates — luxon, `RelativeTime` from admin/shared where relative — the shared piece
- [ ] avatars — ui/avatar with `initials()` from admin/shared — the shared pieces
- [ ] admin "Message reports" page — `PageHeader` + ui/table + Sheet for detail, like Logs — 6 pages use PageHeader
- [ ] Settings › Notifications — another entry in Settings `tabs`, same card/form layout as Appearance
- [ ] not copied from Documents: its drop zone and table layout; not copied from Map: map-only CSS class

## Decision log
| Decision | Chosen option | Why |
| --- | --- | --- |
| Transport | Socket.IO 4 (free, self-hosted) | Reconnection, rooms and acks built in; works on Render |
| Writes | REST; socket only pushes | Reuses auth, validation and rate limits; idempotent retries |
| File storage | GridFS bucket `messages` | Same as Documents; no new service |
| Admin access | No reading others' chats; reports only | Same rule as private documents (user, 2026-12-01) |
| Browser notifications | Only while the app is open in a tab | No service worker / VAPID setup (user, 2026-12-01); Web Push stays open |
| Delivery | All five phases back-to-back, commit per phase, no push | User approval 2026-12-01 |

## Not yet specified
- Web Push (notifications with every tab closed): not built, by choice.

## Always / Never
- Always: tenant scoping on every query; membership checked on every read, write and file download.
- Never: paid services, end-to-end encryption, voice/video calls, link previews (fetching outside
  URLs from the server), email/SMS for messages, multi-instance scaling.

## Progress
| Phase | Status |
| --- | --- |
| 1 Real-time core | done 2026-12-01 |
| 2 Conversation management | done 2026-12-01 |
| 3 Files and voice | done 2026-12-01 |
| 4 Notifications, prefs, blocking, reporting | done 2026-12-01 |
| 5 End-to-end check and docs | done 2026-12-01 |

## Execution record (2026-12-01)
- Shipped as two commits instead of one pair per phase: the backend for phases 1–4 is one service
  (its permission rules belong together), then the frontend and docs. Deviation from the plan's
  commit-per-phase; every phase's check still ran.
- Send rate limit is 60 messages / minute per person (the plan's burst wording was simplified).
- Empty direct chats are listed for nobody until someone writes (the app keeps one being started on screen).
- The page's conversation area is a `<section>`, not `<main>`: the layout's SidebarInset is already
  the page's `<main>` (Map nests a second one; worth fixing there too).
- Verification: backend `npm test` 83/83 (messaging 13); frontend `vitest` 65/65 and `vite build`;
  headless Edge with two accounts on an isolated DB, 25/25 checks: live delivery, typing, read
  receipts, reactions, replies, edit, unsend, delete-for-me, image + voice delivery, wrong type
  refused, drafts, group creation with live notice and badge, group permissions (UI and API),
  rename live, older messages on scroll with position kept, no forced scroll + new-message pill,
  in-chat search jump, server restart with queued message retried once, reports, blocking,
  preferences persisted, phone 390 px / tablet 820 px layouts.
- Bugs the browser run found and fixed: typing signals cancelled on re-render, drafts lost under
  StrictMode, scroll anchor applied before older messages arrived, proxy errors not shown as
  "no connection", details sheet auto-opening on phones, phone message actions hidden (Tailwind v4
  `:where` specificity), focus returning to the dialog trigger instead of the composer.
- Not exercised in a browser: recording with a real microphone (the uploaded voice note path was),
  desktop browser notifications (needs a visible, permitted browser).
