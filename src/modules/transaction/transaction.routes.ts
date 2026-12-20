import { Router } from 'express';
import {
  getTransactionHandler,
  listTransactionsHandler,
  refundTransactionHandler,
  transactionAnalyticsHandler,
} from './transaction.controller.ts';

export const transactionRouter = Router();

// Mounted at /api/admin/transactions (requireAdmin is already applied in routes/admin.ts).
transactionRouter.get('/', listTransactionsHandler);
transactionRouter.get('/analytics', transactionAnalyticsHandler); // keep above '/:id'
transactionRouter.get('/:id', getTransactionHandler);
transactionRouter.post('/:id/refund', refundTransactionHandler);