import { ObjectId } from 'mongodb';
import { db } from '../../config/db.ts';
import { oneOf, ServiceError, str } from '../../lib/admin-helpers.ts';

const messages = () => db.collection('contactMessage');

export const CONTACT_TOPICS = ['general', 'seller', 'listing', 'order'] as const;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function requiredText(value: unknown, name: string, min: number, max: number) {
  const text = str(value);
  if (!text) throw new ServiceError(`${name} is required.`, 400);
  if (text.length < min) throw new ServiceError(`${name} must be at least ${min} characters.`, 400);
  if (text.length > max) throw new ServiceError(`${name} must be at most ${max} characters.`, 400);
  return text;
}

const referenceOf = (id: ObjectId) => `MSG-${String(id).slice(-8).toUpperCase()}`;

/** POST /api/public/contact (open to everyone, rate limited in the controller). */
export async function createContactMessage(
  body: Record<string, unknown>,
  meta: { ip?: string; userAgent?: string },
) {
  // Honeypot: real visitors never fill this hidden field, bots usually do.
  if (str(body.website)) {
    return { id: '', reference: referenceOf(new ObjectId()) };
  }

  const name = requiredText(body.name, 'Name', 2, 80);

  const email = requiredText(body.email, 'Email', 3, 120).toLowerCase();
  if (!EMAIL.test(email)) throw new ServiceError('Enter a valid email address.', 400);

  const topic = oneOf(body.topic, CONTACT_TOPICS, 'topic') ?? 'general';
  const subject = requiredText(body.subject, 'Subject', 3, 120);
  const message = requiredText(body.message, 'Message', 20, 2000);

  const now = new Date();
  const _id = new ObjectId();

  await messages().insertOne({
    _id,
    name,
    email,
    topic,
    subject,
    message,
    status: 'new',
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 300) ?? null,
    createdAt: now,
    updatedAt: now,
  });

  return { id: String(_id), reference: referenceOf(_id) };
}
