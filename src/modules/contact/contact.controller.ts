import { handle } from '../../lib/admin-helpers.ts';
import { createContactMessage } from './contact.service.ts';

/** POST /api/public/contact  (rate limit is applied in contact.routes.ts) */
export const createContactHandler = handle('Could not send your message.', async (req) => {
  const body =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};

  return createContactMessage(body, {
    ip: req.ip,
    userAgent: req.get('user-agent') ?? undefined,
  });
});