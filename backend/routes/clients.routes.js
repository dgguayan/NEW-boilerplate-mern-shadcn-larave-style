import { Router } from 'express';
import mongoose from 'mongoose';
import * as controller from '../controllers/clients.controller.js';
import authMiddleware from '../middlewares/auth.middleware.js';
import tenantMiddleware from '../middlewares/tenant.middleware.js';
import requireRole from '../middlewares/role.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { bulkSchema, createSchema, prefsSchema, updateSchema, viewSchema } from '../validators/clients.validators.js';

const router = Router();

for (const param of ['id', 'viewId']) {
  router.param(param, (req, res, next, value) => {
    if (!mongoose.isValidObjectId(value)) return res.status(404).json({ success: false, message: 'Not found' });
    next();
  });
}

router.use(authMiddleware, tenantMiddleware);

router.get('/', controller.list);
router.post('/', requireRole('manager', 'admin', 'superadmin'), validate(createSchema), controller.create);
router.post('/bulk', validate(bulkSchema), controller.bulk);

router.get('/views', controller.views);
router.post('/views', validate(viewSchema), controller.createView);
router.delete('/views/:viewId', controller.deleteView);

router.get('/:id', controller.get);
router.patch('/:id', validate(updateSchema), controller.update);
router.delete('/:id', requireRole('admin', 'superadmin'), controller.purge);
router.post('/:id/trash', controller.trash);
router.post('/:id/restore', controller.restore);
router.patch('/:id/prefs', validate(prefsSchema), controller.prefs);

export default router;
