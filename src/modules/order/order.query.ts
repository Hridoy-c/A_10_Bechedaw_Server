import { ObjectId, type Document } from 'mongodb';

import {
  ownerFilter,
  searchFilter,
} from '../../lib/admin-helpers.ts';

export const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ADMIN_ORDER_SEARCH_FIELDS = [
  'title',
  'delivery.name',
  'delivery.phone',
  'delivery.address',
  'delivery.city',
  'delivery.district',
  'delivery.area',
];

export function visiblePaidOrdersFilter(): Document {
  return {
    $or: [
      { status: { $ne: 'pending' } },
      { status: 'pending', paymentStatus: 'paid' },
    ],
  };
}

/**
 * Matches an order against an owner id stored either as a string or ObjectId.
 * Some older order documents use `userId` instead of `buyerId`.
 */
export function isOrderOwnedBy(
  doc: Document,
  fields: string[],
  userId: string,
): boolean {
  return fields.some((field) => String(doc[field] ?? '') === userId);
}

export type AdminOrderFilterInput = {
  status?: OrderStatus;
  userId?: string;
  sellerId?: string;
  search?: string;
  matchedUserIds?: ObjectId[];
};

function searchFieldClauses(search: string | undefined): Document[] {
  if (!search) return [];

  const filter = searchFilter(search, ADMIN_ORDER_SEARCH_FIELDS);
  const clauses = filter.$or;

  return Array.isArray(clauses) ? (clauses as Document[]) : [];
}

function matchedUserClauses(matchedUserIds: ObjectId[] = []): Document[] {
  return matchedUserIds.flatMap((id) => {
    const variants = [String(id), id];
    return [
      { buyerId: { $in: variants } },
      { sellerId: { $in: variants } },
    ];
  });
}

/**
 * Builds the effective admin order filter. Every active filter, including
 * status and search, is applied to both the list and its statistics.
 */
export function buildAdminOrderFilter(
  input: AdminOrderFilterInput,
): Document {
  const conditions: Document[] = [visiblePaidOrdersFilter()];

  if (input.status) {
    conditions.push({ status: input.status });
  }

  if (input.userId) {
    conditions.push(ownerFilter(input.userId, ['buyerId', 'userId']));
  }

  if (input.sellerId) {
    conditions.push(ownerFilter(input.sellerId, ['sellerId']));
  }

  const clauses = [
    ...searchFieldClauses(input.search),
    ...matchedUserClauses(input.matchedUserIds),
  ];

  if (clauses.length > 0) {
    conditions.push({ $or: clauses });
  }

  return { $and: conditions };
}

export type AdminOrderStatsFacet = {
  total?: Array<{ count: number }>;
  paid?: Array<{ count: number }>;
  statuses?: Array<{ _id: string; count: number }>;
};

export function adminOrderStatsPipeline(): Document[] {
  return [
    {
      $facet: {
        total: [{ $count: 'count' }],
        paid: [
          { $match: { paymentStatus: 'paid' } },
          { $count: 'count' },
        ],
        statuses: [
          {
            $group: {
              _id: '$status',
              count: { $sum: 1 },
            },
          },
        ],
      },
    },
  ];
}

export function mapAdminOrderStats(facet: AdminOrderStatsFacet | undefined) {
  const statusCounts = new Map(
    (facet?.statuses ?? []).map((entry) => [entry._id, entry.count]),
  );

  return {
    total: facet?.total?.[0]?.count ?? 0,
    paid: facet?.paid?.[0]?.count ?? 0,
    pending: statusCounts.get('pending') ?? 0,
    confirmed: statusCounts.get('confirmed') ?? 0,
    shipped: statusCounts.get('shipped') ?? 0,
    delivered: statusCounts.get('delivered') ?? 0,
    cancelled: statusCounts.get('cancelled') ?? 0,
    refunded: statusCounts.get('refunded') ?? 0,
  };
}

export type OrderTransition =
  | 'confirm-sale'
  | 'ship-sale'
  | 'confirm-delivery';

/** Returns true when the requested transition already happened and is a no-op. */
export function isOrderTransitionIdempotent(
  order: object,
  transition: OrderTransition,
): boolean {
  const status = String((order as { status?: unknown }).status ?? '');
  if (transition === 'confirm-sale') return status === 'confirmed';
  if (transition === 'ship-sale') return status === 'shipped';
  return status === 'delivered';
}

/**
 * Returns why an order transition is invalid for an owned order, or null when
 * the order is eligible. This is evaluated after ownership checks.
 */
export function getOrderTransitionBlockReason(
  order: object,
  transition: OrderTransition,
): { status: number; message: string } | null {
  const value = order as {
    status?: unknown;
    paymentStatus?: unknown;
  };
  const status = String(value.status ?? '');
  const paymentStatus = String(value.paymentStatus ?? 'unpaid');

  if (transition === 'confirm-sale') {
    if (paymentStatus !== 'paid') {
      return {
        status: 409,
        message: `This order cannot be confirmed because payment status is "${paymentStatus}".`,
      };
    }
    if (status !== 'pending') {
      return {
        status: 409,
        message: `This order cannot be confirmed because its current status is "${status}". Only pending orders can be confirmed.`,
      };
    }
    return null;
  }

  if (status !== (transition === 'ship-sale' ? 'confirmed' : 'shipped')) {
    return {
      status: 409,
      message:
        transition === 'ship-sale'
          ? 'Only confirmed orders can be marked as shipped.'
          : 'Only shipped orders can be marked as delivered.',
    };
  }

  if (paymentStatus !== 'paid') {
    return {
      status: 409,
      message: 'This order has not been paid.',
    };
  }

  return null;
}

/**
 * Returns why an order cannot be marked delivered by an admin, or null when
 * the transition is allowed.
 */
export function getAdminDeliveryBlockReason(
  order: object,
): string | null {
  const value = order as {
    status?: unknown;
    paymentStatus?: unknown;
  };

  if (value.paymentStatus !== 'paid') {
    return 'Only paid orders can be marked as delivered.';
  }

  if (!['pending', 'confirmed', 'shipped'].includes(String(value.status))) {
    return 'Only pending, confirmed or shipped paid orders can be marked as delivered.';
  }

  return null;
}
