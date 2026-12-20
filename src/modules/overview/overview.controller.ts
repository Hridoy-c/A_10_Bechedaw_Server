import { handle, ServiceError } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import { getAdminOverview, getBuyerOverview, getSellerOverview } from './overview.service.ts';

/** GET /api/admin/overview */
export const adminOverviewHandler = handle('Could not load the dashboard.', () => getAdminOverview());

/** GET /api/overview/buyer (id always comes from the verified JWT) */
export const buyerOverviewHandler = handle('Could not load your dashboard.', (_req, res) => {
  const user = getAuthenticatedUser(res);
  if (user.role === 'admin') throw new ServiceError('Admin accounts do not have a buyer dashboard.', 403);
  return getBuyerOverview(user.id);
});

/** GET /api/overview/seller (approved, active sellers only via requireSeller) */
export const sellerOverviewHandler = handle('Could not load your dashboard.', (_req, res) =>
  getSellerOverview(getAuthenticatedUser(res).id),
);