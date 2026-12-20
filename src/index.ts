// api/src/index.ts
import app from './app.ts';
import { connectToMongoDB } from './config/db.ts';

await connectToMongoDB();
export default app;