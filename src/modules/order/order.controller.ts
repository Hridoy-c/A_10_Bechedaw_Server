
import { handle } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';

import {
  confirmDeliveryByBuyer,
  confirmOrderBySeller,
  deliverOrderByAdmin,
  getMyOrder,
  getOrderBySession,
  listAdminOrders,
  listMyOrders,
  listMySales,
  shipOrderBySeller,
} from './order.service.ts';

// Buyer: GET own orders
export const listMyOrdersHandler = handle(
  'Could not load your orders.',
  (req, res) =>
    listMyOrders(
      getAuthenticatedUser(res).id,
      req.query,
    ),
);

// Buyer: GET one own order
export const getMyOrderHandler = handle(
  'Could not load this order.',
  (req, res) =>
    getMyOrder(
      getAuthenticatedUser(res).id,
      String(req.params.id ?? ''),
    ),
);

// Seller: GET own sales
export const listMySalesHandler = handle(
  'Could not load your sales.',
  (req, res) =>
    listMySales(
      getAuthenticatedUser(res).id,
      req.query,
    ),
);

// Seller: Confirm paid order
export const confirmSaleHandler = handle(
  'Could not confirm this order.',
  (req, res) =>
    confirmOrderBySeller(
      getAuthenticatedUser(res).id,
      String(req.params.id ?? ''),
    ),
);

// Seller: Mark confirmed order as shipped
export const shipSaleHandler = handle(
  'Could not ship this order.',
  (req, res) =>
    shipOrderBySeller(
      getAuthenticatedUser(res).id,
      String(req.params.id ?? ''),
    ),
);

// Buyer: Confirm delivery
export const confirmDeliveryHandler = handle(
  'Could not confirm delivery.',
  (req, res) =>
    confirmDeliveryByBuyer(
      getAuthenticatedUser(res).id,
      String(req.params.id ?? ''),
    ),
);

// Admin: GET all orders
export const listAdminOrdersHandler = handle(
  'Could not load orders.',
  (req) => listAdminOrders(req.query),
);

// Admin: Mark a paid order as delivered
export const deliverOrderHandler = handle(
  'Could not mark this order as delivered.',
  (req) =>
    deliverOrderByAdmin(
      String(req.params.id ?? ''),
    ),
);

// Buyer: Get order after Stripe checkout
export const orderBySessionHandler = handle(
  'Could not load this order.',
  (req, res) =>
    getOrderBySession(
      getAuthenticatedUser(res).id,
      String(req.params.sessionId ?? ''),
    ),
);
