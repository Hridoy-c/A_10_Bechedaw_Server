import { Router } from 'express';
import { getSellerHandler, listSellersHandler, sellerActionHandler } from './seller.controller.ts';

export const sellerRouter = Router();

// Mounted at /api/v1/seller by routes/index.ts
sellerRouter.get('/', listSellersHandler);
sellerRouter.get('/:id', getSellerHandler);

for (const action of ['approve', 'reject', 'suspend', 'ban', 'reactivate'] as const) {
  sellerRouter.patch(`/:id/${action}`, sellerActionHandler(action));
}
