import { Router } from 'express';
import { requireAuth } from '../../middleware/require-auth.ts';
import { rateLimit } from '../../middleware/rate-limit.ts';
import { checkoutSessionHandler } from './payment.controller.ts';

export const paymentRouter = Router();

// Mounted at /api/payments. The webhook is registered in app.ts (needs the raw body).
paymentRouter.post(
  '/checkout-session',
  requireAuth,
  rateLimit({
    windowMs: 10 * 60_000,
    max: 10,
    message: 'Too many checkout attempts. Please wait a few minutes.',
  }),
  checkoutSessionHandler,
);