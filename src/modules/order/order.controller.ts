import { handle } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import { getOrderBySession, listMyOrders, listMySales } from './order.service.ts';

export const listMyOrdersHandler = handle('Could not load your orders.', (req, res) =>
  listMyOrders(getAuthenticatedUser(res).id, req.query),
);

export const listMySalesHandler = handle('Could not load your sales.', (req, res) =>
  listMySales(getAuthenticatedUser(res).id, req.query),
);

export const orderBySessionHandler = handle('Could not load this order.', (req, res) =>
  getOrderBySession(getAuthenticatedUser(res).id, String(req.params.sessionId)),
);