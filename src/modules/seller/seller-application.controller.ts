import { handle } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import {
  createSellerApplication,
  getMyApplication,
} from './seller-application.service.ts';

/** POST /api/seller/apply */
export const applySellerHandler = handle(
  'Could not submit your seller application.',
  async (req, res) => {
    const user = getAuthenticatedUser(res);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    return createSellerApplication(user.id, body as Record<string, unknown>);
  },
);

/** GET /api/seller/application-status */
export const sellerApplicationStatusHandler = handle(
  'Could not load your seller application.',
  (_req, res) => {
    const user = getAuthenticatedUser(res);
    return getMyApplication(user.id);
  },
);
