import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import * as controller from '../controllers/messages.controller.js';
import authMiddleware from '../middlewares/auth.middleware.js';
import tenantMiddleware from '../middlewares/tenant.middleware.js';
import requireRole from '../middlewares/role.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import {
  conversationSchema, editSchema, forwardSchema, linksSchema, membersSchema, prefsSchema, reactionSchema,
  readSchema, renameSchema, reportSchema, resolveSchema, roleSchema, sendSchema, settingsSchema,
} from '../validators/messages.validators.js';

const router = Router();

for (const param of ['id', 'messageId', 'userId', 'uploadId', 'reportId', 'fileId', 'tenantId']) {
  router.param(param, (req, res, next, value) => {
    if (!mongoose.isValidObjectId(value)) return res.status(404).json({ success: false, message: 'Not found' });
    next();
  });
}

const perUser = (windowMs, max, message) =>
  rateLimit({
    windowMs,
    max,
    keyGenerator: (req) => String(req.user?.userId || req.ip),
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message },
  });

const sendLimiter = perUser(60_000, 60, 'You’re sending messages too quickly. Wait a moment, then try again.');
const uploadLimiter = perUser(60_000, 30, 'Too many files at once. Wait a minute, then send the rest.');
const reportLimiter = perUser(60 * 60_000, 10, 'You’ve sent a lot of reports. Try again later.');
const fileLimiter = rateLimit({ windowMs: 60_000, max: 600, standardHeaders: true, legacyHeaders: false });

// Files open through signed links, which carry their own proof of access.
router.get('/files/:tenantId/:fileId', fileLimiter, controller.file);

router.use(authMiddleware, tenantMiddleware);

router.get('/conversations', controller.list);
router.post('/conversations', validate(conversationSchema), controller.create);
router.get('/unread', controller.unread);
router.get('/people', controller.people);
router.get('/search', controller.search);
router.post('/files/links', validate(linksSchema), controller.fileLinks);

router.get('/conversations/:id', controller.get);
router.put('/conversations/:id', validate(renameSchema), controller.rename);
router.delete('/conversations/:id', controller.removeFromList);
router.put('/conversations/:id/settings', validate(settingsSchema), controller.settings);
router.post('/conversations/:id/clear', controller.clear);
router.post('/conversations/:id/leave', controller.leave);
router.post('/conversations/:id/members', validate(membersSchema), controller.addMembers);
router.put('/conversations/:id/members/:userId', validate(roleSchema), controller.setRole);
router.delete('/conversations/:id/members/:userId', controller.removeMember);
router.post('/conversations/:id/photo', uploadLimiter, controller.uploadPhoto);
router.delete('/conversations/:id/photo', controller.removePhoto);
router.get('/conversations/:id/messages', controller.messages);
router.post('/conversations/:id/messages', sendLimiter, validate(sendSchema), controller.send);
router.post('/conversations/:id/read', validate(readSchema), controller.read);
router.post('/conversations/:id/uploads', uploadLimiter, controller.upload);
router.delete('/uploads/:uploadId', controller.cancelUpload);

router.put('/messages/:messageId', sendLimiter, validate(editSchema), controller.edit);
router.post('/messages/:messageId/unsend', controller.unsend);
router.post('/messages/:messageId/hide', controller.hide);
router.put('/messages/:messageId/reactions', validate(reactionSchema), controller.addReaction);
router.delete('/messages/:messageId/reactions', controller.removeReaction);
router.post('/messages/:messageId/forward', sendLimiter, validate(forwardSchema), controller.forward);
router.post('/messages/:messageId/report', reportLimiter, validate(reportSchema), controller.report);

router.get('/prefs', controller.getPrefs);
router.put('/prefs', validate(prefsSchema), controller.updatePrefs);
router.get('/blocks', controller.blocked);
router.put('/blocks/:userId', controller.block);
router.delete('/blocks/:userId', controller.unblock);

router.get('/reports', requireRole('admin', 'superadmin'), controller.reports);
router.put('/reports/:reportId', requireRole('admin', 'superadmin'), validate(resolveSchema), controller.resolveReport);

export default router;
