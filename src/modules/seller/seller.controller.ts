import { handle, ServiceError } from "../../lib/admin-helpers.ts";
import { getAuthenticatedUser } from "../../middleware/require-auth.ts";
import {
  applySellerAction,
  getApplication,
  getSeller,
  getSellerListings,
  getSellerSales,
  getSellerStats,
  listSellers,
  type SellerAction,
} from "./seller.service.ts";

const id = (req: { params: { id?: string | string[] } }) =>
  String(req.params.id);

/** GET /api/admin/sellers */
export const listSellersHandler = handle("Could not load sellers.", (req) =>
  listSellers(req.query),
);

/** GET /api/admin/sellers/stats */
export const sellerStatsHandler = handle("Could not load seller stats.", () =>
  getSellerStats(),
);

/** GET /api/admin/sellers/:id */
export const getSellerHandler = handle("Could not load this seller.", (req) =>
  getSeller(id(req)),
);

/** GET /api/admin/sellers/:id/application */
export const getApplicationHandler = handle(
  "Could not load the application.",
  (req) => getApplication(id(req)),
);

/** GET /api/admin/sellers/:id/listings */
export const getListingsHandler = handle("Could not load listings.", (req) =>
  getSellerListings(id(req), req.query),
);

/** GET /api/admin/sellers/:id/sales */
export const getSalesHandler = handle("Could not load sales.", (req) =>
  getSellerSales(id(req), req.query),
);

/** PATCH /api/admin/sellers/:id/(approve|reject|suspend|unsuspend|reactivate|ban|unban|reconsider) */
export const sellerActionHandler = (action: SellerAction) =>
  handle(`Could not ${action} this seller.`, async (req, res) => {
    const reason: unknown = req.body?.reason;
    if (
      reason !== undefined &&
      (typeof reason !== "string" || reason.length > 500)
    ) {
      throw new ServiceError(
        '"reason" must be text of at most 500 characters.',
        400,
      );
    }
    const admin = getAuthenticatedUser(res);
    return {
      seller: await applySellerAction(id(req), action, admin.id, reason),
    };
  });
