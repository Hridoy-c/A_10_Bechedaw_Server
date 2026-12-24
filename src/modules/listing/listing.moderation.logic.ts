import { ServiceError, str } from '../../lib/admin-helpers.ts';
import { LISTING_STATUSES, type ListingStatus } from './listing.types.ts';

export const LISTING_REJECTION_REASON_MIN = 3;
export const LISTING_REJECTION_REASON_MAX = 500;

/**
 * Normalizes an admin-supplied listing rejection reason. An empty string or
 * null means "no reason"; any other non-string value or an out-of-range value
 * is rejected on the server.
 */
export function parseListingRejectionReason(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new ServiceError('Rejection reason must be text.', 400);
  }

  const reason = value.trim();
  if (!reason) return null;
  if (reason.length < LISTING_REJECTION_REASON_MIN) {
    throw new ServiceError(
      `Rejection reason must be at least ${LISTING_REJECTION_REASON_MIN} characters.`,
      400,
    );
  }
  if (reason.length > LISTING_REJECTION_REASON_MAX) {
    throw new ServiceError(
      `Rejection reason must be at most ${LISTING_REJECTION_REASON_MAX} characters.`,
      400,
    );
  }
  return reason;
}

export function storedRejectionReason(value: unknown): string | null {
  return typeof value === 'string' && value.trim()
    ? value.trim().slice(0, LISTING_REJECTION_REASON_MAX)
    : null;
}

type ModerationInput = {
  currentStatus: string;
  currentRejectionReason?: unknown;
  status?: unknown;
  rejectionReason?: unknown;
};

type ModerationResult = {
  patch: {
    status?: ListingStatus;
    rejectionReason?: string | null;
  };
  notifyStatus?: 'approved' | 'rejected';
  reasonChanged: boolean;
};

/**
 * Validates admin listing status/rejection changes and produces the patch.
 * Rejecting a listing requires a reason; approving, pending or restoring a
 * listing clears any previous rejection reason. Legacy documents with no
 * rejectionReason field are treated as null.
 */
export function buildAdminListingModerationPatch(
  input: ModerationInput,
): ModerationResult {
  const currentStatus = String(input.currentStatus ?? 'pending');
  const currentReason = storedRejectionReason(input.currentRejectionReason);
  const statusProvided = input.status !== undefined;
  const reasonProvided = input.rejectionReason !== undefined;

  let nextStatus = currentStatus;
  const patch: ModerationResult['patch'] = {};

  if (statusProvided) {
    const statusText = str(input.status);
    if (
      !statusText ||
      !(LISTING_STATUSES as readonly string[]).includes(statusText)
    ) {
      throw new ServiceError(
        `Invalid listing status. Use one of: ${LISTING_STATUSES.join(', ')}.`,
        400,
      );
    }

    const status = statusText as ListingStatus;
    if (currentStatus === 'sold' && status !== 'sold') {
      throw new ServiceError('Sold listings cannot be reopened.', 409);
    }

    patch.status = status;
    nextStatus = status;
  }

  const requestedReason = reasonProvided
    ? parseListingRejectionReason(input.rejectionReason)
    : undefined;

  if (nextStatus === 'rejected') {
    if (reasonProvided) {
      if (!requestedReason) {
        throw new ServiceError(
          'A rejection reason is required when rejecting a listing.',
          400,
        );
      }
      patch.rejectionReason = requestedReason;
    } else if (!currentReason) {
      throw new ServiceError(
        'A rejection reason is required when rejecting a listing.',
        400,
      );
    }
  } else {
    if (requestedReason) {
      throw new ServiceError(
        'A rejection reason can only be set for a rejected listing.',
        400,
      );
    }

    if (
      (statusProvided || reasonProvided) &&
      (currentReason !== null || patch.rejectionReason !== undefined)
    ) {
      patch.rejectionReason = null;
    }
  }

  const statusChanged = statusProvided && nextStatus !== currentStatus;
  const nextReason =
    nextStatus === 'rejected'
      ? patch.rejectionReason !== undefined
        ? patch.rejectionReason
        : currentReason
      : null;
  const reasonChanged = nextReason !== currentReason;

  let notifyStatus: 'approved' | 'rejected' | undefined;
  if (nextStatus === 'rejected' && (statusChanged || reasonChanged)) {
    notifyStatus = 'rejected';
  } else if (nextStatus === 'approved' && statusChanged) {
    notifyStatus = 'approved';
  }

  return { patch, notifyStatus, reasonChanged };
}
