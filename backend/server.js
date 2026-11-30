import 'dotenv/config';
import app from './app.js';
import connectDB from './config/db.js';
import logger from './utils/logger.js';
import { startReminderJob } from './services/notification.service.js';
import { attachMessaging } from './services/messaging-realtime.js';
import { startUploadCleanupJob } from './services/messaging-uploads.service.js';

const PORT = process.env.PORT || 5000;

(async () => {
  await connectDB();
  const server = app.listen(PORT, () => {
    logger.info(`Server running on port ${PORT} [${process.env.NODE_ENV}]`);
  });
  // Real-time messaging (Socket.IO) shares the API's port.
  attachMessaging(server);
  startUploadCleanupJob();
  // Event reminders for people going to events starting within 24 hours.
  if (process.env.REMINDERS !== 'off') startReminderJob();
})();
