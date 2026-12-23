export type SellerAuthorizationUser = {
  role?: unknown;
  sellerStatus?: unknown;
  sellerSuspended?: unknown;
};

/**
 * Returns the authorization failure for approved-seller endpoints, or null
 * when the authenticated account is an active approved seller.
 */
export function getSellerAccessError(
  user: SellerAuthorizationUser,
): { status: number; message: string } | null {
  if (user.role !== 'seller') {
    return { status: 403, message: 'Seller access required.' };
  }
  if (user.sellerStatus !== 'approved') {
    return { status: 403, message: 'Approved seller access required.' };
  }
  if (user.sellerSuspended) {
    return { status: 403, message: 'This seller account is suspended.' };
  }
  return null;
}
