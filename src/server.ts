import 'dotenv/config';
import app from './app.ts';
import { assertRequiredEnv } from './config/env.ts';
import { connectToMongoDB } from './config/db.ts';

assertRequiredEnv();

const port = Number(process.env.PORT ?? 5000);

try {
  await connectToMongoDB();
} catch (error) {
  console.error('API startup aborted because MongoDB is unavailable.', error);
  process.exit(1);
}

app.listen(port, () => {
  console.log(`API listening on http://localhost:${port}`);
});
