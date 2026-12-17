import type { Request, Response } from 'express';
import {
  applySellerAction,
  getSellerDetails,
  listSellers,
  ServiceError,
  type SellerAction,
} from './seller.service.ts';

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ServiceError) {
    return res.status(error.status).json({ error: error.message });
  }
  console.error(fallback, error);
  return res.status(500).json({ error: fallback });
}

/** GET /api/v1/seller */
export async function listSellersHandler(_req: Request, res: Response) {
  try {
    const sellers = await listSellers();
    res.status(200).json({ count: sellers.length, sellers });
  } catch (error) {
    fail(res, error, 'Could not load sellers.');
  }
}

/** GET /api/v1/seller/:id */
export async function getSellerHandler(req: Request, res: Response) {
  try {
    res.status(200).json(await getSellerDetails(String(req.params.id)));
  } catch (error) {
    fail(res, error, 'Could not load seller details.');
  }
}

/** PATCH /api/v1/seller/:id/(approve|reject|suspend|ban|reactivate) */
export function sellerActionHandler(action: SellerAction) {
  return async (req: Request, res: Response) => {
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : undefined;
      const seller = await applySellerAction(String(req.params.id), action, reason);
      res.status(200).json({ seller });
    } catch (error) {
      fail(res, error, `Could not ${action} this seller.`);
    }
  };
}
