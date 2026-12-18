import 'dotenv/config';
import app from './app.js';
import connectDB from './config/db.js';
import logger from './utils/logger.js';
import { quietly, startReminderJob } from './services/notification.service.js';
import { attachMessaging } from './services/messaging-realtime.js';
import { startUploadCleanupJob } from './services/messaging-uploads.service.js';
import { sendTeamReminders } from './services/teams/work.js';
import { sendClientReminders } from './services/clients/jobs.js';
import { runReportJobs } from './services/reports/jobs.js';
import { startTeamDelivery } from './services/teams/delivery.js';

const PORT = process.env.PORT || 5000;

(async () => {
  await connectDB();
  const server = app.listen(PORT, () => {
    logger.info(`Server running on port ${PORT} [${process.env.NODE_ENV}]`);
  });
  // Real-time messaging (Socket.IO) shares the API's port.
  attachMessaging(server);
  startUploadCleanupJob();
  startTeamDelivery();
  // Event reminders for people going to events starting within 24 hours.
  if (process.env.REMINDERS !== 'off') {
    startReminderJob();
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await quietly('team deadlines', () => sendTeamReminders());
        await quietly('client reminders', () => sendClientReminders());
        await quietly('report jobs', () => runReportJobs());
      } finally {
        running = false;
      }
    };
    tick();
    setInterval(tick, 5 * 60_000).unref();
  }
})();
