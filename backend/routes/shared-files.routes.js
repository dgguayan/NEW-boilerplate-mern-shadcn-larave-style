import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import * as controller from '../controllers/documents.controller.js';
import validate from '../middlewares/validate.middleware.js';
import { linkPasswordSchema } from '../validators/documents.validators.js';

// Links to one file that anyone with the link can open, no sign-in. Read-only.
const router = Router();

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests. Please try again in a minute.' },
});
// Password guesses: a few a minute per address and link.
const passwordLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  keyGenerator: (req) => `${req.ip}:${req.params.token}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many tries. Please wait a minute.' },
});

router.use(limiter);
router.get('/:token', controller.publicMeta);
router.post('/:token/content', passwordLimiter, validate(linkPasswordSchema), controller.publicContent);

export default router;
