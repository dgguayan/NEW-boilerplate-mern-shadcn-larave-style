# MERN Multi-Tenant SaaS Boilerplate

Production-ready MERN stack with JWT auth, RBAC, multi-tenancy, and full CRUD. Deploy backend to Render, frontend to Vercel.

## Quick start

```bash
# 1. Clone & install
cd backend && cp .env.example .env   # fill in MONGO_URI + secrets
npm install

cd ../frontend && cp .env.example .env
npm install

# 2. Seed the database (optional)
cd backend && npm run seed

# 3. Run both servers
cd backend  && npm run dev   # http://localhost:5000
cd frontend && npm run dev   # http://localhost:5173
```

## Seed test accounts (tenantSlug: acme / password: Password123!)

| Role        | Email                  |
|-------------|------------------------|
| superadmin  | superadmin@acme.com    |
| admin       | admin@acme.com         |
| manager     | manager@acme.com       |
| user        | user@acme.com          |

---

## Architecture

```
browser  →  React (Vite)  →  Axios (Bearer token)
                                     ↓
                            Express (Render)
                              ├─ CORS + Helmet
                              ├─ Rate limiter
                              ├─ auth.middleware   ← verifies JWT
                              ├─ role.middleware   ← RBAC check
                              ├─ tenant.middleware ← scopes queries
                              ├─ Joi validation
                              └─ controllers → services → Mongoose
                                                               ↓
                                                        MongoDB Atlas
```

## Security checklist

- [x] JWT access tokens (15 min) + HTTP-only cookie refresh tokens (7 days)
- [x] bcrypt password hashing (12 rounds)
- [x] Helmet security headers
- [x] CORS restricted to `FRONTEND_URL`
- [x] Rate limiting on auth routes (20 req / 15 min) + global (300 req / min)
- [x] Joi input validation on all routes
- [x] Body size limit (10kb)
- [x] Tenant isolation on every DB query (no cross-tenant leakage)
- [x] Soft deletes (no permanent data loss)
- [x] Centralized error handler (no stack traces in production)

## Teams

Teams are available from the workspace sidebar at `/teams`. Managers and workspace administrators can create teams or departments. The team owner and workspace administrators can transfer ownership, configure permissions, archive teams, and recover teams from trash.

Run `npm run migrate:teams` from `backend/` with the target `MONGO_URI` before deploying. The command creates the Teams indexes and the Calendar team lookup index. It is safe to rerun. Existing projects and events have optional completion and team fields, so existing records need no backfill. Use MongoDB Atlas, a replica set, or a sharded cluster for team operations that write multiple records, including membership transfers, recoverable deletion, and hierarchy changes. For local development, a single-node replica set is sufficient. Personal preferences work with standalone MongoDB.

- Public teams are discoverable by workspace accounts and support self-service joining. Restricted teams are discoverable and require approval. Private teams appear only to their members, the owner, and workspace administrators.
- Leaders, assistants, managers, members, and guests have built-in roles. Owners and workspace administrators can define custom roles and set team-wide or individual overrides. Denials take precedence for ordinary members.
- Invitations go to existing active workspace accounts through the notification bell and the Teams inbox. Provision an account through the existing workspace flow before sending an invitation to an external collaborator. Temporary memberships expire automatically for permission checks.
- Teams can link projects, documents, group conversations, and events. Linked records follow their source module's access rules. File owners can grant view access through a team link, and scheduled team meetings appear in Calendar. Access follows the current team membership and resource policy.
- Completion reports use UTC days. The preceding period has the same length as the selected period. Workload counts reflect current assignments, and historical completions remain recorded when a task is reopened or removed. CSV opens in spreadsheet tools, and the report offers a browser print and PDF view.
- Archived teams retain their work and membership history. Recovery from trash restores the archived record, with the option to rename it when a replacement team has claimed its name.
- The API sends due-task reminders while the server is running. `REMINDERS=off` disables the scheduled Calendar and Teams reminder checks, and also stops the Reports schedules and alerts. Team notifications are queued in the same transaction as the changes that generate them and retried after delivery failures.

### Teams showcase data

Run `npm run seed:teams` from `backend/` to add the showcase directly to the existing `acme` workspace. For another existing workspace, run `npm run seed:teams -- workspace-slug`. Use your usual account to open Teams. The seeder assigns showcase work to active workspace accounts and adds missing records on reruns.

Start with **Storefront Experience** for tasks and workload reports, **Pickup Launch Council** for cross-department work, and **Financial Close** for completed goals. **North Region Rollout Pod** demonstrates an empty roster, and **Spring Partner Roadshow** is available in Trash.

## Clients

Client management at `/clients`: directory, profile, contacts, deals pipeline, invoices and payments, timeline, tasks, files, custom fields, health score, import and merge.

- Managers and administrators can add clients. A client's owner or an administrator can edit it, move it to the trash (kept 30 days) and manage its deals and invoices. Custom fields, merge and permanent deletion are for administrators.
- People with the `user` role never see deal values, invoices, payments, lifetime value or outstanding amounts. The server strips them and the tabs are hidden.
- Invoice numbers run `INV-YYYY-0001` per workspace and are never reused. Only drafts can be edited; paid and void invoices are final.
- Nothing extra to set up and no replica set needed.

### Clients sample data

Run `cd backend && npm run seed:clients` after `npm run seed` (and optionally `seed:documents` / `seed:calendar`, whose first few files and events it links to clients). It replaces the Acme workspace's clients data only: about 30 clients across every status, tier, industry, source and sentiment, so every health band shows; contacts, timeline entries with mentions and pinned notes, tasks, deals in every stage, invoices in every state (draft, sent, partly paid, paid, overdue, void), custom fields of every type, a trashed client, and "Pied Piper" / "Pied Piper, Inc." as near-duplicates to try merge. The ten client names on the seeded projects become clients and those projects are linked. Sign in as `admin@acme.com` for starred, pinned and a saved view, or `user@acme.com` to see what the `user` role can't. Rerun it any time; it never touches another workspace.

### Reports sample data

Run `cd backend && npm run seed:reports` after `npm run seed` and `npm run seed:clients` (it makes its own history, so `seed:calendar`, `seed:documents` and `seed:messages` are optional and don't conflict). It adds 18 months of history to the Acme workspace so every report has something to show: 24 more clients (a third billed in EUR) with churn and reactivation history, invoices in every state and ageing bucket, USD and EUR payments every month, 3–6 deals won and lost per quarter with varied lost reasons, projects finished on time, late and over budget plus overdue ones, three teams (one private) with tasks completed every week and some blocked or overdue, calendar events, documents with views, downloads and active, expired and revoked links, direct and group conversations with a few message reports, and audit entries in every category. Sign in as `admin@acme.com` to see all of it; `user@acme.com` sees no money or admin reports.

It then adds the Reports library, built with the real services as three of the seeded accounts, so every record passes the same checks as one made in the app: four saved reports (a private one for `manager@acme.com`, a team one, a workspace one and a money report shared with the workspace, which `user@acme.com` sees as “unavailable”) with stars, two dashboards of five or six widgets (“Business overview” is the admin's default; “Team workload” goes to a team the manager belongs to), three goals (one reached, one on track and one behind, with targets worked out from today's figures so the statuses hold on any day), a weekly and a monthly schedule each with a past snapshot per recipient and its notification, three alerts (“Invoices due in the last 90 days above 10,000 USD” triggered yesterday and still inside its cooldown, “Fewer than 3 deals won this quarter” and “No new clients in 30 days”), one open share link and one expired, and three notes on the revenue chart. Every schedule and alert is set to run later, so the server's first report-job tick sends nothing. The share link's address isn't printed; open it from Reports. A workspace seeded before this existed gets the library on the next `seed:reports`, with no reset.

Every record it adds is listed in the `report_seed_registry` collection, so a second run adds nothing and `npm run seed:reports -- --reset` removes exactly those records (other seed data is untouched; invoice numbers keep counting up). Reports, dashboards, goals and the like that people made are kept; stars and notes on a seeded report go with it. If you rerun `seed:clients`, run `seed:reports` again afterwards: it notices the sample is gone and rebuilds it. Audit entries and document activity expire after `AUDIT_LOG_RETENTION_DAYS` (a year), so the oldest months of those two thin out over time.

## Messages

Real-time direct and group chat at `/messages`, inside each workspace.

**What it does:** text with emoji, reactions, replies, forwarding, editing (15 minutes), unsending for everyone (24 hours) and deleting for yourself; images, videos, documents and voice messages (up to 25 MB each); typing, online/last seen, and sent / delivered / read receipts ("read by n" in groups); pinned, archived and muted chats; search across people, chats and messages; group names, photos, members and admins; blocking and reporting. Drafts are kept per chat in the browser, unsent messages retry after a dropped connection without being stored twice, and older messages load as you scroll up.

**Setup:** nothing extra. Real-time updates use [Socket.IO](https://socket.io) on the API's own port (no paid service). Files are stored in MongoDB GridFS (bucket `messages`). Sample chats that show every feature: `cd backend && npm run seed:messages` (after `npm run seed`), then sign in as `admin@acme.com` or `user@acme.com`. It replaces the Acme workspace's conversations; the list of what it covers is at the top of `backend/scripts/seed-messages.js`.

| Setting | Where | Default |
| --- | --- | --- |
| `MESSAGES_MAX_MB` | backend `.env` | `25` (largest file per attachment) |
| `FRONTEND_URL` | backend `.env` | must list the frontend's origin; the live connection uses the same CORS rule as the API |
| `VITE_API_URL` | frontend `.env` | the live connection goes to this URL's origin; when it is relative (`/api`), the Vite dev server proxies `/socket.io` |

**Rules the API enforces:** people only reach conversations they are in (from when they joined until they left); administrators cannot read other people's chats and see reported messages only, with the five messages before each, on **Message reports**. Every file link is signed for one person, lasts 30 minutes, and is checked again on each request. Uploads never sent are deleted after a day.

**Notifications:** a pop-up notice and an optional sound for messages in other chats, browser notifications (with permission) while the app is open in a tab, an unread badge on **Messages** in the sidebar, and bell notifications when someone adds you to a group. Each person sets these in **Settings → Notifications**; muted chats never notify.

**Not included (yet):**
- Notifications when no tab is open (Web Push needs a service worker and VAPID keys).
- Several backend instances: presence and live delivery run in one server process. Scaling out needs the Socket.IO Redis adapter and a shared presence store.
- End-to-end encryption, voice/video calls, link previews, and email or SMS for missed messages.
- Read receipts can't be turned off per person.

## Deployment

### Backend → Render

1. Create a new **Web Service** → connect your repo → set root to `backend/`
2. Build command: `npm install`
3. Start command: `npm start`
4. Add environment variables (from `.env.example`)
5. Keep it to **one instance**: messaging's live connection (WebSockets, supported on Render) keeps presence in memory

### Frontend → Vercel

1. Import repo → set root to `frontend/`
2. Set `VITE_API_URL` to your Render backend URL
3. Add a `vercel.json` for SPA routing (already included)

---

## Extending

### Add a new resource (e.g. Tasks)

1. `models/Task.model.js` — include `tenantId`, `createdBy`, `deleted`
2. `services/task.service.js` — all queries filter by `tenantId`
3. `controllers/task.controller.js` — thin, calls service
4. `routes/task.routes.js` — apply `authMiddleware`, `tenantMiddleware`, `requireRole`
5. `app.js` — `app.use('/api/tasks', taskRoutes)`
6. Frontend: `src/api/task.api.js` + new page

### Add a new role

- Add to the `ROLES` array in `User.model.js`
- Update `ROLE_HIERARCHY` in `AuthContext.jsx`
- Add permission checks in `project.service.js` and route middleware
