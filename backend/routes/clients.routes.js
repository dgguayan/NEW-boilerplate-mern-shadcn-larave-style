import { Router } from 'express';
import mongoose from 'mongoose';
import * as controller from '../controllers/clients.controller.js';
import authMiddleware from '../middlewares/auth.middleware.js';
import tenantMiddleware from '../middlewares/tenant.middleware.js';
import requireRole from '../middlewares/role.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import {
  activitySchema, activityUpdateSchema, bulkSchema, contactSchema, contactUpdateSchema, createSchema, prefsSchema,
  taskSchema, taskUpdateSchema, updateSchema, viewSchema,
} from '../validators/clients.validators.js';

const router = Router();

for (const param of ['id', 'viewId', 'itemId']) {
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

router.get('/tasks/mine', controller.myTasks);

router.get('/:id', controller.get);
router.patch('/:id', validate(updateSchema), controller.update);
router.delete('/:id', requireRole('admin', 'superadmin'), controller.purge);
router.post('/:id/trash', controller.trash);
router.post('/:id/restore', controller.restore);
router.patch('/:id/prefs', validate(prefsSchema), controller.prefs);

router.get('/:id/contacts', controller.contacts);
router.post('/:id/contacts', validate(contactSchema), controller.addContact);
router.patch('/:id/contacts/:itemId', validate(contactUpdateSchema), controller.updateContact);
router.delete('/:id/contacts/:itemId', controller.deleteContact);

router.get('/:id/activity', controller.activity);
router.post('/:id/activity', validate(activitySchema), controller.addActivity);
router.patch('/:id/activity/:itemId', validate(activityUpdateSchema), controller.updateActivity);
router.delete('/:id/activity/:itemId', controller.deleteActivity);

router.get('/:id/tasks', controller.tasks);
router.post('/:id/tasks', validate(taskSchema), controller.addTask);
router.patch('/:id/tasks/:itemId', validate(taskUpdateSchema), controller.updateTask);
router.delete('/:id/tasks/:itemId', controller.deleteTask);

export default router;
