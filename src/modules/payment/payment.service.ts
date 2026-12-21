import { ObjectId, type Document } from 'mongodb';
import type Stripe from 'stripe';
import { db } from '../../config/db.ts';
import { ServiceError, str } from '../../lib/admin-helpers.ts';
import { getStripe } from '../../lib/stripe.ts';
import type { AuthenticatedUser } from '../../middleware/require-auth.ts';
import { orders } from '../order/order.service.ts';

const listings = () => db.collection('listing');
const users = () => db.collection('user');

const CURRENCY = (process.env.STRIPE_CURRENCY ?? 'bdt').toLowerCase();
const CLIENT_URL = (process.env.CLIENT_URL ?? 'http://localhost:3000').replace(/\/$/, '');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BD_PHONE = /^(?:\+?88)?01[3-9]\d{8}$/;

function text(value: unknown, name: string, min: number, max: number) {
  const v = str(value);
  if (!v || v.length < min) throw new ServiceError(`${name} is required.`, 400);
  if (v.length > max) throw new ServiceError(`${name} must be at most ${max} characters.`, 400);
  return v;
}

function parseDelivery(raw: unknown) {
  if (!raw || typeof raw !== 'object') throw new ServiceError('Delivery details are required.', 400);
  const d = raw as Record<string, unknown>;

  const email = text(d.email, 'Email', 3, 120);
  if (!EMAIL.test(email)) throw new ServiceError('Enter a valid email address.', 400);

  const phone = text(d.phone, 'Phone number', 5, 20).replace(/[\s-]/g, '');
  if (!BD_PHONE.test(phone)) throw new ServiceError('Enter a valid Bangladeshi mobile number.', 400);

  const instructions = typeof d.instructions === 'string' ? d.instructions.trim() : '';
  if (instructions.length > 300) {
    throw new ServiceError('Instructions must be at most 300 characters.', 400);
  }

  return {
    fullName: text(d.fullName, 'Full name', 2, 80),
    email,
    phone,
    division: text(d.division, 'Division', 2, 40),
    district: text(d.district, 'District', 2, 40),
    area: text(d.area, 'Area', 2, 80),
    address: text(d.address, 'Address', 10, 200),
    instructions: instructions || null,
  };
}

/* POST /api/payments/checkout-session */
export async function createCheckoutSession(user: AuthenticatedUser, body: Record<string, unknown>) {
  if (user.role === 'admin') throw new ServiceError('Admin accounts cannot place orders.', 403);

  const listingIdText = str(body.listingId);
  if (!listingIdText || !ObjectId.isValid(listingIdText)) {
    throw new ServiceError('Listing not found.', 404);
  }
  const delivery = parseDelivery(body.delivery);

  // The price ALWAYS comes from the database, never from the browser.
  const listing = await listings().findOne({ _id: new ObjectId(listingIdText) });
  if (!listing || listing.status !== 'approved') {
    throw new ServiceError('This item is no longer available.', 409);
  }
  if (String(listing.sellerId) === user.id) {
    throw new ServiceError("You can't buy your own listing.", 400);
  }

  const seller = ObjectId.isValid(String(listing.sellerId))
    ? await users().findOne(
        { _id: new ObjectId(String(listing.sellerId)) },
        { projection: { banned: 1, sellerSuspended: 1 } },
      )
    : null;
  if (!seller || seller.banned || seller.sellerSuspended) {
    throw new ServiceError('This seller is currently unavailable.', 409);
  }

  const price = Number(listing.price ?? 0);
  if (!Number.isFinite(price) || price <= 0) {
    throw new ServiceError('This listing has an invalid price.', 409);
  }

  const images = Array.isArray(listing.images) ? listing.images : [];
  const image = images.find((v): v is string => typeof v === 'string') ?? null;

  const now = new Date();
  const order: Document = {
    _id: new ObjectId(),
    listingId: listing._id,
    sellerId: new ObjectId(String(listing.sellerId)),
    buyerId: new ObjectId(user.id),
    userId: new ObjectId(user.id), // existing admin screens also look up by userId
    title: String(listing.title ?? 'Listing'),
    image,
    total: price,
    currency: CURRENCY,
    status: 'pending',
    delivery,
    stripeSessionId: null,
    paymentIntent: null,
    createdAt: now,
    updatedAt: now,
  };
  await orders().insertOne(order);

  try {
    const session = await getStripe().checkout.sessions.create({
      mode: 'payment',
      customer_email: delivery.email,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: CURRENCY,
            unit_amount: Math.round(price * 100),
            product_data: {
              name: order.title as string,
              ...(image?.startsWith('https://') ? { images: [image] } : {}),
            },
          },
        },
      ],
      metadata: { orderId: String(order._id), listingId: String(listing._id), buyerId: user.id },
      success_url: `${CLIENT_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${CLIENT_URL}/checkout/${listing._id}?canceled=true`,
    });

    if (!session.url) throw new ServiceError('Stripe did not return a payment link.', 502);

    await orders().updateOne(
      { _id: order._id },
      { $set: { stripeSessionId: session.id, updatedAt: new Date() } },
    );
    return { url: session.url };
  } catch (error) {
    await orders().deleteOne({ _id: order._id });
    if (error instanceof ServiceError) throw error;
    console.error('[payment] stripe session failed', error);
    throw new ServiceError('Could not start payment. Please try again.', 502);
  }
}

/* ------------------------------- webhook ------------------------------- */

const LOCK_MS = 2 * 60_000;

async function releaseLock(orderId: ObjectId) {
  await orders().updateOne({ _id: orderId }, { $unset: { settleLock: '' } });
}

async function markPaid(session: Stripe.Checkout.Session) {
  if (session.payment_status !== 'paid') return;

  const order = await orders().findOne({ stripeSessionId: session.id });
  if (!order) {
    console.error('[webhook] no order for session', session.id);
    return;
  }

  // Only pending orders are processed. paid / delivered / refunded / cancelled = nothing to do.
  if (order.status !== 'pending') return;

  // What Stripe charged must match what we stored.
  const expected = Math.round(Number(order.total ?? 0) * 100);
  const sameCurrency =
    String(session.currency ?? '').toLowerCase() === String(order.currency ?? '').toLowerCase();
  if (session.amount_total !== expected || !sameCurrency) {
    console.error('[webhook] amount/currency mismatch', {
      orderId: String(order._id),
      expected,
      got: session.amount_total,
      currency: session.currency,
    });
    await orders().updateOne(
      { _id: order._id },
      { $set: { paymentMismatch: true, updatedAt: new Date() } },
    );
    return; // needs a manual look; do not mark paid, do not retry forever
  }

  const paymentIntent =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : (session.payment_intent?.id ?? null);

  // Atomic claim: the webhook, a retry and syncCheckoutSession can run together,
  // but only ONE of them gets past this point (a stale lock from a crash can be re-claimed).
  const now = new Date();
  const claimed = await orders().findOneAndUpdate(
    {
      _id: order._id,
      status: 'pending',
      $or: [
        { settleLock: { $exists: false } },
        { settleLock: null },
        { settleLock: { $lt: new Date(now.getTime() - LOCK_MS) } },
      ],
    },
    { $set: { settleLock: now, paymentIntent, updatedAt: now } },
  );
  if (!claimed) return; // someone else is already settling this order

  // Atomic: only ONE buyer can flip approved -> sold.
  const listingClaim = await listings().findOneAndUpdate(
    { _id: order.listingId, status: 'approved' },
    { $set: { status: 'sold', soldAt: now, soldOrderId: order._id, updatedAt: now } },
  );

  // A crash after the listing flipped but before the order was saved: this same order owns the sale.
  const ownsSale =
    Boolean(listingClaim) ||
    Boolean(await listings().findOne({ _id: order.listingId, soldOrderId: order._id }, { projection: { _id: 1 } }));

  if (!ownsSale) {
    // Someone else bought it first: give the money back.
    if (!paymentIntent) {
      console.error('[webhook] no payment intent to refund for order', String(order._id));
      await releaseLock(order._id);
      return;
    }

    try {
      await getStripe().refunds.create(
        { payment_intent: paymentIntent, metadata: { orderId: String(order._id), reason: 'item_sold_to_other_buyer' } },
        { idempotencyKey: `auto-refund-${String(order._id)}` },
      );
    } catch (error) {
      if ((error as { code?: string }).code !== 'charge_already_refunded') {
        // Not recorded as refunded: release the lock and let Stripe retry the webhook.
        await releaseLock(order._id);
        console.error('[webhook] refund failed, will retry:', paymentIntent, error);
        throw error;
      }
    }

    await orders().updateOne(
      { _id: order._id },
      {
        $set: {
          status: 'refunded',
          refundStatus: 'succeeded',
          refundReason: 'Item was sold to another buyer.',
          refundedAt: new Date(),
          updatedAt: new Date(),
        },
        $unset: { settleLock: '' },
      },
    );
    return;
  }

  await orders().updateOne(
    { _id: order._id },
    {
      $set: { status: 'paid', paymentIntent, paidAt: new Date(), updatedAt: new Date() },
      $unset: { settleLock: '' },
    },
  );
}
async function markCancelled(session: Stripe.Checkout.Session) {
  await orders().updateOne(
    { stripeSessionId: session.id, status: 'pending' },
    { $set: { status: 'cancelled', updatedAt: new Date() } },
  );
}

export async function syncCheckoutSession(sessionId: string) {
  if (!sessionId.startsWith('cs_')) return;
  try {
    const session = await getStripe().checkout.sessions.retrieve(sessionId);
    if (session.payment_status === 'paid') {
      await markPaid(session);
    } else if (session.status === 'expired') {
      await markCancelled(session);
    }
  } catch (error) {
    console.error('[payment] could not sync checkout session', sessionId, error);
  }
}

export async function handleStripeEvent(event: Stripe.Event) {
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      return markPaid(event.data.object as Stripe.Checkout.Session);
    case 'checkout.session.expired':
    case 'checkout.session.async_payment_failed':
      return markCancelled(event.data.object as Stripe.Checkout.Session);
          case 'charge.refunded':
      return markRefundedFromCharge(event.data.object as Stripe.Charge);
    default:
      return;
  }
}

async function markRefundedFromCharge(charge: Stripe.Charge) {
  if (!charge.refunded) return; // ignore partial refunds
  const paymentIntent =
    typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  if (!paymentIntent) return;

  const refund = (charge as unknown as { refunds?: { data?: Array<{ id: string }> } }).refunds?.data?.[0];
  await orders().updateOne(
    { paymentIntent, status: { $in: ['paid', 'delivered'] }, refundStatus: { $ne: 'processing' } },
    {
      $set: {
        status: 'refunded',
        refundId: refund?.id ?? null,
        refundAmount: charge.amount_refunded / 100,
        refundStatus: 'succeeded',
        refundedAt: new Date(),
        updatedAt: new Date(),
      },
    },
  );
}