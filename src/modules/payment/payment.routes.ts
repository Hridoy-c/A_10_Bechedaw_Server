import { Router } from 'express';
import { requireAuth } from '../../middleware/require-auth.ts';
import { checkoutSessionHandler } from './payment.controller.ts';

export const paymentRouter = Router();

// Mounted at /api/payments. The webhook is registered in app.ts (needs the raw body).
paymentRouter.post('/checkout-session', requireAuth, checkoutSessionHandler);