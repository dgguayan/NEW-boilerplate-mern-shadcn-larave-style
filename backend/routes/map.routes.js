import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import * as controller from '../controllers/map.controller.js';
import authMiddleware from '../middlewares/auth.middleware.js';
import tenantMiddleware from '../middlewares/tenant.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import {
  createLocationSchema,
  alertCreateSchema,
  alertUpdateSchema,
  importLocationsSchema,
  isochroneSchema,
  itemSchemas,
  placeNoteSchema,
  placeSchema,
  routeSchema,
  shareSchema,
  updateLocationSchema,
} from '../validators/map.validators.js';

const router = Router();

for (const param of ['id', 'placeId']) {
  router.param(param, (req, res, next, value) => {
    if (!mongoose.isValidObjectId(value)) return res.status(404).json({ success: false, message: 'Not found' });
    next();
  });
}

router.use(authMiddleware, tenantMiddleware);

// Search, routing and weather go to shared public services: limited per person.
const geoLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 90,
  keyGenerator: (req) => String(req.user?.userId || req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many map lookups. Please wait a minute and try again.' },
});
router.get('/geo/search', geoLimiter, controller.search);
router.get('/geo/reverse', geoLimiter, controller.reverse);
router.post('/geo/route', geoLimiter, validate(routeSchema), controller.route);
router.get('/geo/weather', geoLimiter, controller.weather);
router.post('/geo/isochrone', geoLimiter, validate(isochroneSchema), controller.isochrone);

// Live sharing: a phone sends a position every 15 s or so; this leaves room without allowing floods.
const shareLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: (req) => String(req.user?.userId || req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Location updates are arriving too fast. Sharing continues with the next one.' },
});
router.get('/live', controller.getLive);
router.put('/live/share', shareLimiter, validate(shareSchema), controller.share);
router.delete('/live/share', controller.stopSharing);
router.post('/alerts', validate(alertCreateSchema), controller.createAlert);
router.put('/alerts/:id', validate(alertUpdateSchema), controller.updateAlert);
router.delete('/alerts/:id', controller.deleteAlert);

router.get('/locations', controller.listLocations);
router.post('/locations', validate(createLocationSchema), controller.createLocation);
router.post('/locations/import', validate(importLocationsSchema), controller.importLocations);
router.put('/locations/:id', validate(updateLocationSchema), controller.updateLocation);
router.delete('/locations/:id', controller.deleteLocation);

for (const [kind, path] of [['collection', 'collections'], ['route', 'routes'], ['drawing', 'drawings']]) {
  router.get(`/${path}`, controller.listItems(kind));
  router.get(`/${path}/:id`, controller.getItem(kind));
  router.post(`/${path}`, validate(itemSchemas[kind].create), controller.createItem(kind));
  router.put(`/${path}/:id`, validate(itemSchemas[kind].update), controller.updateItem(kind));
  router.delete(`/${path}/:id`, controller.deleteItem(kind));
  router.post(`/${path}/:id/copy`, controller.copyItem(kind));
}
router.post('/collections/:id/places', validate(placeSchema), controller.addPlace);
router.put('/collections/:id/places/:placeId', validate(placeNoteSchema), controller.updatePlace);
router.delete('/collections/:id/places/:placeId', controller.removePlace);

export default router;
