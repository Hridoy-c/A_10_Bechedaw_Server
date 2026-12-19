import { Router } from 'express';
import {
  getApplicationHandler,
  getListingsHandler,
  getSalesHandler,
  getSellerHandler,
  sellerStatsHandler,
  listSellersHandler,
  sellerActionHandler,
} from './seller.controller.ts';

export const sellerRouter = Router();

// Mounted at /api/admin/sellers by routes/admin.ts (admin-only)
sellerRouter.get('/', listSellersHandler);
sellerRouter.get('/stats', sellerStatsHandler);
sellerRouter.get('/:id', getSellerHandler);
sellerRouter.get('/:id/application', getApplicationHandler);
sellerRouter.get('/:id/listings', getListingsHandler);
sellerRouter.get('/:id/sales', getSalesHandler);

for (const action of [
  'approve',
  'reject',
  'suspend',
  'reactivate',
  'unsuspend',
  'ban',
  'unban',
  'reconsider',
] as const) {
  sellerRouter.patch(`/:id/${action}`, sellerActionHandler(action));
}
