import 'dotenv/config';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import cors from 'cors';
import router from './routes/index.ts';
import { pingDatabase } from './config/db.ts';
import { stripeWebhookHandler } from './modules/payment/payment.controller.ts';
import { aiRouter } from './modules/ai/ai.routes.ts';

const app: Express = express();

app.disable('x-powered-by');

// TRUST_PROXY=1 when behind one proxy (Vercel, nginx...). Needed for correct req.ip.
const proxy = process.env.TRUST_PROXY?.trim();
if (proxy) app.set('trust proxy', /^\d+$/.test(proxy) ? Number(proxy) : proxy);

// Security headers (no extra dependency).
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

const allowedOrigins = (process.env.CLIENT_URL ?? 'http://localhost:3000')
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

// Stripe needs the untouched raw body, so this goes FIRST.
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), stripeWebhookHandler);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  }),
);

// Only routes that accept base64 images get the big body limit.
const smallJson = express.json({ limit: '100kb' });
const bigJson = express.json({ limit: '20mb' });
const IMAGE_ROUTES = [
  /^\/api\/users\/me\/?$/,
  /^\/api\/listings(\/[^/]+)?\/?$/,
  /^\/api\/seller\/apply\/?$/,
  /^\/api\/(admin\/)?categories(\/[^/]+)?\/?$/,
];
app.use((req, res, next) =>
  IMAGE_ROUTES.some((r) => r.test(req.path)) ? bigJson(req, res, next) : smallJson(req, res, next),
);

// Liveness never depends on the database. Readiness reports 503 when Mongo is
// unavailable so deployments do not receive traffic before storage is ready.
app.get('/api/health', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok' });
});

app.get('/api/ready', async (_req: Request, res: Response) => {
  const ready = await pingDatabase();
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    database: ready ? 'connected' : 'unavailable',
  });
});

// AI routes first so the general /api router can't swallow them.
app.use('/api/ai', aiRouter);
app.use('/api', router);

app.get('/', (_req: Request, res: Response) => {
  res.send('Bechedaw API is running');
});

// Unknown /api paths -> JSON, not Express HTML.
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'Not found.' });
});

// Bad JSON, oversized bodies and any uncaught error -> JSON.
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const e = err as { type?: string; status?: number } | undefined;

  if (e?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body is too large.' });
  }
  if (e?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({ error: 'Invalid JSON body.' });
  }

  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Something went wrong.' });
});

export default app;