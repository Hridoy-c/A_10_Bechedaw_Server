import { handle } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import { getAnalytics, getTransaction, listTransactions, refundTransaction } from './transaction.service.ts';

const id = (req: { params: { id?: string | string[] } }) => String(req.params.id);
const body = (req: { body?: unknown }): Record<string, unknown> =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};

export const listTransactionsHandler = handle('Could not load transactions.', (req) => listTransactions(req.query));
export const transactionAnalyticsHandler = handle('Could not load analytics.', (req) => getAnalytics(req.query));
export const getTransactionHandler = handle('Could not load this transaction.', (req) => getTransaction(id(req)));
export const refundTransactionHandler = handle('Could not process the refund.', (req, res) =>
  refundTransaction(id(req), getAuthenticatedUser(res).id, body(req)),
);