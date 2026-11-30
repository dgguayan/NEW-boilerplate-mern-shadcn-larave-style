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
