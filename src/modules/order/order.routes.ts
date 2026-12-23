
import { Router } from 'express';

import {
  requireAuth,
  requireSeller,
} from '../../middleware/require-auth.ts';

import {
  confirmDeliveryHandler,
  confirmSaleHandler,
  deliverOrderHandler,
  getMyOrderHandler,
  listAdminOrdersHandler,
  listMyOrdersHandler,
  listMySalesHandler,
  orderBySessionHandler,
  shipSaleHandler,
} from './order.controller.ts';

export const orderRouter = Router();

// Mounted at /api/orders

// Buyer routes
orderRouter.get('/my', requireAuth, listMyOrdersHandler);

orderRouter.get('/my/:id', requireAuth, getMyOrderHandler);

orderRouter.patch(
  '/my/:id/confirm-delivery',
  requireAuth,
  confirmDeliveryHandler,
);

orderRouter.get(
  '/by-session/:sessionId',
  requireAuth,
  orderBySessionHandler,
);

// Seller routes
orderRouter.get(
  '/sales',
  requireSeller,
  listMySalesHandler,
);

orderRouter.patch(
  '/sales/:id/confirm',
  requireSeller,
  confirmSaleHandler,
);

orderRouter.patch(
  '/sales/:id/ship',
  requireSeller,
  shipSaleHandler,
);

// Admin routes
// Mounted at /api/admin/orders
// requireAdmin is already applied in routes/admin.ts.

export const adminOrderRouter = Router();

adminOrderRouter.get('/', listAdminOrdersHandler);

adminOrderRouter.patch('/:id/deliver', deliverOrderHandler);
