import { handle, ServiceError } from '../../lib/admin-helpers.ts';
import { createContactMessage } from './contact.service.ts';

const WINDOW_MS = 15 * 60_000;
const MAX_MESSAGES = 5;
const hits = new Map<string, { count: number; reset: number }>();

/** Small in-memory limiter so one client cannot flood the inbox. */
function isLimited(key: string) {
  const now = Date.now();
  if (hits.size > 1000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);

  const entry = hits.get(key);
  if (!entry || entry.reset < now) {
    hits.set(key, { count: 1, reset: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_MESSAGES;
}

/** POST /api/public/contact */
export const createContactHandler = handle('Could not send your message.', async (req) => {
  if (isLimited(req.ip ?? 'unknown')) {
    throw new ServiceError('You have sent too many messages. Please try again later.', 429);
  }

  const body =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};

  return createContactMessage(body, {
    ip: req.ip,
    userAgent: req.get('user-agent') ?? undefined,
  });
});