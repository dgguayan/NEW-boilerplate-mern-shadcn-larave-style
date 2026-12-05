import 'dotenv/config';
import mongoose from 'mongoose';
import { assertLocalDemoTarget, seedTeams } from './teams-demo/storage.js';

try {
  if (process.argv.length > 3 || process.argv[2]?.startsWith('-')) throw new Error('Usage: npm run seed:teams [-- workspace-slug]');
  const uri = process.env.MONGO_URI;
  assertLocalDemoTarget(uri, process.env.NODE_ENV);
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 7000 });
  const result = await seedTeams(mongoose.connection.db, process.argv[2]);
  console.log(`Teams showcase in ${result.workspace}. Rows added:`);
  console.table(result.counts);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
