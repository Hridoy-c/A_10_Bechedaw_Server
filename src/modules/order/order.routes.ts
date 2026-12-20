import { Router } from 'express';
import { requireAuth, requireSeller } from '../../middleware/require-auth.ts';
import {
  listAdminOrdersHandler,
  listMyOrdersHandler,
  listMySalesHandler,
  markAdminOrderDeliveredHandler,
  markSaleDeliveredHandler,
  orderBySessionHandler,
} from './order.controller.ts';

export const orderRouter = Router();

// Mounted at /api/orders
orderRouter.get('/my', requireAuth, listMyOrdersHandler);
orderRouter.get('/sales', requireSeller, listMySalesHandler);
orderRouter.patch('/sales/:id/deliver', requireSeller, markSaleDeliveredHandler);
orderRouter.get('/by-session/:sessionId', requireAuth, orderBySessionHandler);

export const adminOrderRouter = Router();

// Mounted at /api/admin/orders (protected by requireAdmin in routes/admin.ts)
adminOrderRouter.get('/', listAdminOrdersHandler);
adminOrderRouter.patch('/:id/deliver', markAdminOrderDeliveredHandler);
