import 'dotenv/config';
import mongoose from 'mongoose';
import CalendarEvent from '../models/CalendarEvent.model.js';
import Notification from '../models/Notification.model.js';
import { teamModels } from '../models/Team.model.js';

try {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false });
  const topology = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!topology.setName && topology.msg !== 'isdbgrid') {
    throw new Error('Team writes require a MongoDB replica set or sharded cluster.');
  }
  for (const model of [...teamModels, CalendarEvent, Notification]) {
    await model.createIndexes();
  }
  console.log('Teams collections and indexes are ready.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
