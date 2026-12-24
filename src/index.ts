// api/src/index.ts
import 'dotenv/config';
import app from './app.ts';
import { assertRequiredEnv } from './config/env.ts';
import { connectToMongoDB } from './config/db.ts';

assertRequiredEnv();

try {
  await connectToMongoDB();
} catch (error) {
  // Keep the serverless handler available: /api/ready will return 503 and
  // database-backed routes fail without claiming the service is ready.
  console.error('MongoDB connection failed during startup:', error);
}

export default app;
