import Stripe from 'stripe';
import { ServiceError } from './admin-helpers.ts';

let client: Stripe | null = null;

export function getStripe() {
  if (client) return client;
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) {
    console.error('[stripe] STRIPE_SECRET_KEY is missing in this environment');
    throw new ServiceError('Payments are not configured.', 500);
  }
  client = new Stripe(key);
  return client;
}