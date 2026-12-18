import { Router } from 'express';
import mongoose from 'mongoose';
import * as controller from '../controllers/reports.controller.js';
import authMiddleware from '../middlewares/auth.middleware.js';
import tenantMiddleware from '../middlewares/tenant.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import {
  dashboardSchema, dashboardUpdateSchema, defaultSchema, favoriteSchema, noteSchema, overviewSchema, querySchema, runSchema, savedListSchema, savedSchema, savedUpdateSchema,
} from '../validators/reports.validators.js';

const router = Router();

for (const param of ['id', 'noteId']) {
  router.param(param, (req, res, next, value) => {
    if (!mongoose.isValidObjectId(value)) return res.status(404).json({ success: false, message: 'Not found' });
    next();
  });
}

router.use(authMiddleware, tenantMiddleware);

router.get('/catalog', controller.catalog);
router.get('/overview', validate(overviewSchema, 'query'), controller.overview);
router.post('/query', validate(querySchema), controller.query);

router.get('/saved', validate(savedListSchema, 'query'), controller.listSaved);
router.post('/saved', validate(savedSchema), controller.createSaved);
router.get('/saved/:id', controller.getSaved);
router.patch('/saved/:id', validate(savedUpdateSchema), controller.updateSaved);
router.delete('/saved/:id', controller.deleteSaved);
router.post('/saved/:id/duplicate', controller.duplicateSaved);
router.put('/saved/:id/favorite', validate(favoriteSchema), controller.favoriteSaved);
router.post('/saved/:id/run', validate(runSchema), controller.runSaved);
router.get('/saved/:id/notes', controller.listNotes);
router.post('/saved/:id/notes', validate(noteSchema), controller.createNote);
router.delete('/notes/:noteId', controller.deleteNote);

router.get('/dashboards', controller.listDashboards);
router.post('/dashboards', validate(dashboardSchema), controller.createDashboard);
router.get('/dashboards/:id', controller.getDashboard);
router.patch('/dashboards/:id', validate(dashboardUpdateSchema), controller.updateDashboard);
router.delete('/dashboards/:id', controller.deleteDashboard);
router.put('/dashboards/:id/default', validate(defaultSchema), controller.defaultDashboard);

export default router;
