import { handle } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import {
  banUser,
  getMe,
  getUser,
  getUserOrders,
  listUsers,
  promoteUser,
  unbanUser,
  updateMe,
} from './user.service.ts';

const id = (req: { params: { id?: string | string[] } }) => String(req.params.id);
const body = (req: { body?: unknown }) =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? (req.body as Record<string, unknown>)
    : {};

/** GET /api/admin/users */
export const listUsersHandler = handle('Could not load users.', (req) => listUsers(req.query));

/** GET /api/admin/users/:id */
export const getUserHandler = handle('Could not load this user.', (req) => getUser(id(req)));

/** GET /api/admin/users/:id/orders */
export const getUserOrdersHandler = handle('Could not load orders.', (req) => getUserOrders(id(req), req.query));

/** PATCH /api/admin/users/:id/ban */
export const banUserHandler = handle('Could not ban this user.', (req) => banUser(id(req)));

/** PATCH /api/admin/users/:id/unban */
export const unbanUserHandler = handle('Could not unban this user.', (req) => unbanUser(id(req)));

/** PATCH /api/admin/users/:id/promote */
export const promoteUserHandler = handle('Could not promote this user.', (req) => promoteUser(id(req)));

/** GET /api/users/me */
export const getMeHandler = handle('Could not load your profile.', (_req, res) =>
  getMe(getAuthenticatedUser(res).id),
);

/** PATCH /api/users/me */
export const patchMeHandler = handle('Could not update your profile.', (req, res) =>
  updateMe(getAuthenticatedUser(res).id, body(req)),
);
