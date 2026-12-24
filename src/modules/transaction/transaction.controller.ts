import { handle } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import { getAnalytics, getTransaction, listTransactions } from './transaction.read.service.ts';


import { refundTransaction } from './transaction.service.ts';

type RequestWithId = {
  params: {
    id?: string | string[];
  };
};

type RequestWithBody = {
  body?: unknown;
};

const getId = (req: RequestWithId): string => {
  const value = req.params.id;

  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
};

const getBody = (req: RequestWithBody): Record<string, unknown> => {
  const value = req.body;

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
};

// GET /api/admin/transactions
export const listTransactionsHandler = handle(
  'Could not load transactions.',
  (req) => listTransactions(req.query),
);

// GET /api/admin/transactions/analytics
export const transactionAnalyticsHandler = handle(
  'Could not load analytics.',
  (req) => getAnalytics(req.query),
);

// GET /api/admin/transactions/:id
export const getTransactionHandler = handle(
  'Could not load this transaction.',
  (req) => getTransaction(getId(req)),
);

// POST /api/admin/transactions/:id/refund
export const refundTransactionHandler = handle(
  'Could not process the refund.',
  (req, res) =>
    refundTransaction(
      getId(req),
      getAuthenticatedUser(res).id,
      getBody(req),
    ),
);