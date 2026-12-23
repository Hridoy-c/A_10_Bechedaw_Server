import { ServiceError, str } from '../../lib/admin-helpers.ts';

export type SellerApplicationStatus =
  | 'none'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'suspended'
  | 'banned';

type SellerApplicationAccountFields = {
  role?: unknown;
  sellerStatus?: unknown;
  sellerSuspended?: unknown;
  banned?: unknown;
};

type ExistingSellerApplicationFields = {
  userId?: unknown;
  email?: unknown;
  status?: unknown;
};

export type ValidSellerApplicationInput = {
  businessName: string;
  businessDescription: string;
  address: string;
  phone: string;
  nidNumber: string | null;
};

function requiredText(value: unknown, name: string, min: number, max: number) {
  const text = str(value);
  if (!text) throw new ServiceError(`${name} is required.`, 400);
  if (text.length < min || text.length > max) {
    throw new ServiceError(`${name} must be ${min}-${max} characters.`, 400);
  }
  return text;
}

function optionalText(value: unknown, name: string, max: number) {
  if (value === undefined || value === null || value === '') return null;
  const text = str(value);
  if (!text || text.length > max) {
    throw new ServiceError(`${name} must be text of at most ${max} characters.`, 400);
  }
  return text;
}

/**
 * Resolves the current seller application status. Account-level bans and
 * suspensions always take precedence over the stored application status.
 */
export function resolveSellerApplicationStatus(
  account: object,
  fallback?: unknown,
): SellerApplicationStatus {
  const value = account as SellerApplicationAccountFields;
  if (value.banned) return 'banned';
  if (value.sellerSuspended) return 'suspended';

  const status = value.sellerStatus ?? fallback;
  if (
    status === 'pending' ||
    status === 'approved' ||
    status === 'rejected'
  ) {
    return status;
  }
  return 'none';
}

/**
 * Applies the eligibility rules for creating or resubmitting a seller
 * application. Ownership and duplicate-email checks use the existing
 * application passed in by the service.
 */
export function getSellerApplicationEligibilityError(
  account: object,
  existing: object | null | undefined,
): { status: number; message: string } | null {
  const accountValue = account as SellerApplicationAccountFields;
  const existingValue = existing as ExistingSellerApplicationFields | null | undefined;

  if (accountValue.role === 'admin') {
    return {
      status: 403,
      message: 'Admin accounts cannot apply to become sellers.',
    };
  }

  if (accountValue.banned || accountValue.sellerSuspended) {
    return {
      status: 403,
      message: 'This account cannot submit a seller application.',
    };
  }

  const currentStatus = resolveSellerApplicationStatus(
    account,
    existingValue?.status,
  );

  if (currentStatus === 'approved') {
    return {
      status: 409,
      message: 'This account is already an approved seller.',
    };
  }

  if (existing && currentStatus === 'pending') {
    return {
      status: 409,
      message: 'A seller application is already pending.',
    };
  }

  return null;
}

/** Normalizes and validates seller application fields. */
export function validateSellerApplicationInput(
  body: Record<string, unknown>,
): ValidSellerApplicationInput {
  const businessName = requiredText(body.businessName, 'Business name', 2, 120);
  const businessDescription = requiredText(
    body.businessDescription,
    'Business description',
    10,
    1000,
  );
  const address = requiredText(
    body.businessAddress ?? body.address,
    'Business address',
    5,
    200,
  );
  const phone = requiredText(body.phone, 'Phone number', 5, 30);
  const nidNumber = optionalText(body.nidNumber, 'NID number', 50);

  if (body.termsAccepted !== true) {
    throw new ServiceError('You must accept the terms and conditions.', 400);
  }

  return { businessName, businessDescription, address, phone, nidNumber };
}

/** Every seller application lookup is scoped to the authenticated owner. */
export function sellerApplicationOwnerFilter(userId: string) {
  const ownerId = str(userId);
  if (!ownerId) {
    throw new ServiceError('User not found.', 404);
  }
  return { userId: ownerId };
}

export function isDuplicateEmailApplication(
  existing: object | null | undefined,
  userId: string,
  email: string,
) {
  if (!existing) return false;
  const value = existing as ExistingSellerApplicationFields;
  const matchesEmail =
    String(value.email ?? '').toLowerCase() === email.toLowerCase();
  return matchesEmail && String(value.userId ?? '') !== userId;
}
