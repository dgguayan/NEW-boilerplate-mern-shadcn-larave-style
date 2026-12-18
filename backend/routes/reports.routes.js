import { Router } from 'express';
import mongoose from 'mongoose';
import * as controller from '../controllers/reports.controller.js';
import authMiddleware from '../middlewares/auth.middleware.js';
import tenantMiddleware from '../middlewares/tenant.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { overviewSchema, querySchema } from '../validators/reports.validators.js';

const router = Router();

router.param('id', (req, res, next, value) => {
  if (!mongoose.isValidObjectId(value)) return res.status(404).json({ success: false, message: 'Not found' });
  next();
});

router.use(authMiddleware, tenantMiddleware);

router.get('/catalog', controller.catalog);
router.get('/overview', validate(overviewSchema, 'query'), controller.overview);
router.post('/query', validate(querySchema), controller.query);

export default router;
