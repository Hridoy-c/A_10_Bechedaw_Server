import { handle, ServiceError } from '../../lib/admin-helpers.ts';
import { chat, optionalUser, type ChatTurn } from './ai.service.ts';

const WINDOW_MS = 5 * 60_000;
const MAX_REQUESTS = 20;
const hits = new Map<string, { count: number; reset: number }>();

/** Small in-memory limiter so the Gemini key can't be drained by one client. */
function isLimited(key: string) {
  const now = Date.now();
  if (hits.size > 1000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);

  const entry = hits.get(key);
  if (!entry || entry.reset < now) {
    hits.set(key, { count: 1, reset: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_REQUESTS;
}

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

/** POST /api/ai/chat */
export const chatHandler = handle('The assistant could not answer right now.', async (req) => {
  if (isLimited(req.ip ?? 'unknown')) {
    throw new ServiceError('You are sending messages too quickly. Please wait a moment.', 429);
  }
  const messages = parseMessages(req.body?.messages);
  const user = await optionalUser(req.headers.authorization);
  return chat(messages, user);
});