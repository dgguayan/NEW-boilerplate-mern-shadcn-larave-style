import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { publicShare } from '../controllers/reports.controller.js';
import { CLOSED } from '../services/reports/share.js';

// A shared report anyone with the link can open, no sign-in. Read-only, never cached or indexed.
const router = Router();

router.use((_req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  next();
});
// Limited like the documents shared file.
router.use(rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests. Please try again in a minute.' },
}));
router.get('/:token', publicShare);
// A token that can't even be decoded (`%E0%A4%A`) is a closed link like any other, not a different error.
router.use((err, _req, res, next) => (err?.status === 400 && err.name === 'URIError' ? res.status(404).json({ success: false, message: CLOSED }) : next(err)));

export default router;
