import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import * as controller from '../controllers/documents.controller.js';
import authMiddleware from '../middlewares/auth.middleware.js';
import tenantMiddleware from '../middlewares/tenant.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { accessSchema, copySchema, derivedSchema, folderSchema, linkSchema, updateSchema } from '../validators/documents.validators.js';

const router = Router();

router.param('id', (req, res, next, value) => {
  if (!mongoose.isValidObjectId(value)) return res.status(404).json({ success: false, message: 'Document not found' });
  next();
});
for (const param of ['linkId', 'projectId', 'clientId']) {
  router.param(param, (req, res, next, value) => {
    if (!mongoose.isValidObjectId(value)) return res.status(404).json({ success: false, message: 'Not found' });
    next();
  });
}
router.param('no', (req, res, next, value) => {
  if (!/^\d{1,6}$/.test(value)) return res.status(404).json({ success: false, message: 'That version no longer exists.' });
  next();
});

router.use(authMiddleware, tenantMiddleware);

const uploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: (req) => String(req.user?.userId || req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many uploads at once. Wait a minute, then upload the rest.' },
});

router.get('/', controller.list);
router.get('/recent', controller.recent);
router.get('/search', controller.search);
router.get('/trash', controller.listTrash);
router.delete('/trash', controller.emptyTrash);
router.post('/folders', validate(folderSchema), controller.createFolder);
router.post('/files', uploadLimiter, controller.upload); // body: the file (application/octet-stream)
router.get('/members', controller.members);
router.get('/for-project/:projectId', controller.forProject);

router.get('/:id', controller.get);
router.put('/:id', validate(updateSchema), controller.update);
router.delete('/:id', controller.trash);
router.post('/:id/restore', controller.restore);
router.delete('/:id/purge', controller.purge);
router.post('/:id/copy', validate(copySchema), controller.copy);
router.put('/:id/derived', validate(derivedSchema), controller.setDerived);
router.put('/:id/star', controller.star);
router.delete('/:id/star', controller.unstar);
router.get('/:id/content', controller.content);
router.get('/:id/thumbnail', controller.thumbnail);
router.get('/:id/activity', controller.activity);
router.post('/:id/versions', uploadLimiter, controller.addVersion);
router.post('/:id/versions/:no/restore', controller.restoreVersion);
router.delete('/:id/versions/:no', controller.deleteVersion);
router.put('/:id/access', validate(accessSchema), controller.setAccess);
router.get('/:id/links', controller.listLinks);
router.post('/:id/links', validate(linkSchema), controller.createLink);
router.delete('/:id/links/:linkId', controller.revokeLink);
router.put('/:id/projects/:projectId', controller.linkProject);
router.delete('/:id/projects/:projectId', controller.unlinkProject);
router.put('/:id/clients/:clientId', controller.linkClient);
router.delete('/:id/clients/:clientId', controller.unlinkClient);
router.get('/:id/used-in', controller.usedIn);

export default router;
