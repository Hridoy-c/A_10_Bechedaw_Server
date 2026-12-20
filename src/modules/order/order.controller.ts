import { handle } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import {
  getOrderBySession,
  listAdminOrders,
  listMyOrders,
  listMySales,
  markOrderDeliveredByAdmin,
  markOrderDeliveredBySeller,
} from './order.service.ts';

export const listMyOrdersHandler = handle('Could not load your orders.', (req, res) =>
  listMyOrders(getAuthenticatedUser(res).id, req.query),
);

export const listMySalesHandler = handle('Could not load your sales.', (req, res) =>
  listMySales(getAuthenticatedUser(res).id, req.query),
);

export const markSaleDeliveredHandler = handle('Could not update order status.', (req, res) =>
  markOrderDeliveredBySeller(getAuthenticatedUser(res).id, String(req.params.id ?? '')),
);

export const listAdminOrdersHandler = handle('Could not load orders.', (req) =>
  listAdminOrders(req.query),
);

export const markAdminOrderDeliveredHandler = handle('Could not update order status.', (req) =>
  markOrderDeliveredByAdmin(String(req.params.id ?? '')),
);

export const orderBySessionHandler = handle('Could not load this order.', (req, res) =>
  getOrderBySession(getAuthenticatedUser(res).id, String(req.params.sessionId)),
);
