import 'dotenv/config';
import express, { type Express, type Request, type Response } from 'express';
import cors from 'cors';
import router from './routes/index.ts';
import { stripeWebhookHandler } from './modules/payment/payment.controller.ts';

const app: Express = express();

// Stripe needs the untouched raw body to verify the signature, so this goes FIRST.
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), stripeWebhookHandler);

app.use(express.json({ limit: '20mb' }));
app.use(
  cors({
    origin: process.env.CLIENT_URL ?? 'http://localhost:3000',
    allowedHeaders: ['Content-Type', 'Authorization'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  }),
);

app.use('/api', router);

app.get('/', (req: Request, res: Response) => {
  res.send('Bechedaw API is running');
});

export default app;