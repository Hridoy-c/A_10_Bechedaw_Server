import { handle, ServiceError } from '../../lib/admin-helpers.ts';
import type { AuthenticatedUser } from '../../middleware/require-auth.ts';
import { chat, type ChatTurn } from './ai.service.ts';

function parseMessages(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) throw new ServiceError('Messages are required.', 400);

  const turns = raw
    .filter(
      (m): m is ChatTurn =>
        Boolean(m) &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string' &&
        m.content.trim().length > 0,
    )
    .slice(-10)
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 1000) }));

  // Gemini needs the conversation to start with a user turn.
  while (turns.length && turns[0].role !== 'user') turns.shift();
  if (!turns.length || turns[turns.length - 1].role !== 'user') {
    throw new ServiceError('Send a message first.', 400);
  }
  return turns;
}

/** POST /api/ai/chat  (rate limit + optionalAuth are applied in ai.routes.ts) */
export const chatHandler = handle('The assistant could not answer right now.', async (req, res) => {
  const messages = parseMessages(req.body?.messages);
  const auth = res.locals.authUser as AuthenticatedUser | undefined;
  return chat(messages, auth ? { id: auth.id, role: auth.role } : null);
});