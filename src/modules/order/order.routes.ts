import { Router } from 'express';
import { requireAuth, requireSeller } from '../../middleware/require-auth.ts';
import {
  listMyOrdersHandler,
  listMySalesHandler,
  orderBySessionHandler,
} from './order.controller.ts';

export const orderRouter = Router();

// Mounted at /api/orders
orderRouter.get('/my', requireAuth, listMyOrdersHandler);
orderRouter.get('/sales', requireSeller, listMySalesHandler);
orderRouter.get('/by-session/:sessionId', requireAuth, orderBySessionHandler);