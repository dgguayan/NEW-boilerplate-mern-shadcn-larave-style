import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';

import corsOptions from './config/cors.js';
import authRoutes from './routes/auth.routes.js';
import projectRoutes from './routes/project.routes.js';
import teamRoutes from './routes/team.routes.js';
import calendarRoutes from './routes/calendar.routes.js';
import adminRoutes from './routes/admin.routes.js';
import notificationRoutes from './routes/notification.routes.js';
import publicRoutes from './routes/public.routes.js';
import { maskToken } from './utils/maskToken.js';
import publicReportRoutes from './routes/public-reports.routes.js';
import mapRoutes from './routes/map.routes.js';
import documentRoutes from './routes/documents.routes.js';
import sharedFileRoutes from './routes/shared-files.routes.js';
import messagingRoutes from './routes/messages.routes.js';
import clientRoutes from './routes/clients.routes.js';
import reportRoutes from './routes/reports.routes.js';
import errorMiddleware from './middlewares/error.middleware.js';

const app = express();

// ── Security headers ─────────────────────────────────────
app.use(helmet());
app.set('trust proxy', 1); // Required for rate limiting behind Render/Vercel proxy

// ── CORS ─────────────────────────────────────────────────
app.use(cors(corsOptions));

// ── Global rate limit ────────────────────────────────────
app.use(rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
}));

// ── Parsers ───────────────────────────────────────────────
// Calendar events carry long descriptions and undo snapshots; everything else keeps the 10kb cap.
app.use('/api/calendar', express.json({ limit: '200kb' }));
// Map imports and drawings carry many coordinates.
app.use('/api/map', express.json({ limit: '2mb' }));
// Document search text and preview images (uploads themselves are streamed, never parsed).
app.use('/api/documents', express.json({ limit: '600kb' }));
// Messages carry up to 4,000 characters (several bytes each).
app.use('/api/messaging', express.json({ limit: '64kb' }));
// Team policy changes can include several custom roles and permission overrides.
app.use('/api/teams', express.json({ limit: '48kb' }));
// A CSV import sends up to 1,000 client rows in one request.
app.use('/api/clients/import', express.json({ limit: '1mb' }));
app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

// ── Logging ───────────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  // A share link's token is its only secret: it is masked in the access log.
  morgan.token('url', (req) => maskToken(req.originalUrl || req.url || ''));
  morgan.token('referrer', (req) => maskToken(req.headers.referer || req.headers.referrer));
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
}

// ── Health check ──────────────────────────────────────────
app.get('/api/health', (_req, res) => res.json({ status: 'ok', timestamp: new Date() }));

// ── Routes ────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/teams', teamRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/public/reports', publicReportRoutes); // before the events routes; share tokens never reach a log
app.use('/api/public', publicRoutes);
app.use('/api/map', mapRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/share', sharedFileRoutes);
app.use('/api/messaging', messagingRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/reports', reportRoutes);

// ── 404 ───────────────────────────────────────────────────
app.use((_req, res) => res.status(404).json({ success: false, message: 'Route not found' }));

// ── Error handler (must be last, 4 args) ─────────────────
app.use(errorMiddleware);

export default app;
