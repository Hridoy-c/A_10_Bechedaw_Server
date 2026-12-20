import 'dotenv/config';
import express, { type Express, type Request, type Response } from 'express';
import cors from 'cors';
import router from './routes/index.ts';
import { stripeWebhookHandler } from './modules/payment/payment.controller.ts';
import { aiRouter } from './modules/ai/ai.routes.ts';

const app: Express = express();

// Comma-separated list in .env, e.g.
// CLIENT_URL=http://localhost:3000,http://127.0.0.1:3000,https://bechedaw.com
const allowedOrigins = (process.env.CLIENT_URL ?? 'http://localhost:3000')
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

// Stripe needs the untouched raw body to verify the signature, so this goes FIRST.
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), stripeWebhookHandler);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  }),
);
app.use(express.json({ limit: '20mb' }));

// AI routes first so the general /api router can't swallow them.
app.use('/api/ai', aiRouter);
app.use('/api', router);

app.get('/', (req: Request, res: Response) => {
  res.send('Bechedaw API is running');
});

export default app;