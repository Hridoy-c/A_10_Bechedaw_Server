import type { Request, Response } from 'express';
import { handle } from '../../lib/admin-helpers.ts';
import { getStripe } from '../../lib/stripe.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import { createCheckoutSession, handleStripeEvent } from './payment.service.ts';
import {
  getBuyerPaymentReceipt,
  listBuyerPayments,
} from './payment.history.service.ts';

/** POST /api/payments/checkout-session */
export const checkoutSessionHandler = handle('Could not start checkout.', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  return createCheckoutSession(getAuthenticatedUser(res), body);
});

/** GET /api/payments/my */
export const listMyPaymentsHandler = handle(
  'Could not load your payment history.',
  (_req, res) => listBuyerPayments(getAuthenticatedUser(res).id, _req.query),
);

/** GET /api/payments/my/:orderId/receipt */
export const getMyReceiptHandler = handle(
  'Could not load this receipt.',
  (req, res) =>
    getBuyerPaymentReceipt(
      getAuthenticatedUser(res).id,
      String(req.params.orderId ?? ''),
    ),
);

/** POST /api/payments/webhook  (raw body, no JWT: Stripe signs the request) */
export async function stripeWebhookHandler(req: Request, res: Response) {
  const signature = req.headers['stripe-signature'];
  const secret = process.env.STRIPE_WEBHOOK_SECRET;

  if (typeof signature !== 'string' || !secret) {
    return res.status(400).json({ error: 'Webhook not configured.' });
  }

  let event;
  try {
    event = getStripe().webhooks.constructEvent(req.body as Buffer, signature, secret);
  } catch (error) {
    console.error('[webhook] bad signature', error);
    return res.status(400).json({ error: 'Invalid signature.' });
  }

  try {
    await handleStripeEvent(event);
    return res.json({ received: true });
  } catch (error) {
    console.error('[webhook] handler failed', error);
    return res.status(500).json({ error: 'Handler failed.' }); // Stripe will retry
  }
}