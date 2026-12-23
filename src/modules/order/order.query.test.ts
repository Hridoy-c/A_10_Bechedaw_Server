import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ObjectId } from 'mongodb';

import {
  ownerFilter,
  ServiceError,
} from '../../lib/admin-helpers.ts';
import {
  adminOrderStatsPipeline,
  buildAdminOrderFilter,
  getAdminDeliveryBlockReason,
  getOrderTransitionBlockReason,
  isOrderOwnedBy,
  isOrderTransitionIdempotent,
  mapAdminOrderStats,
  visiblePaidOrdersFilter,
} from './order.query.ts';

type Clause = Record<string, unknown>;

function conditionsOf(filter: Clause): Clause[] {
  const conditions = filter.$and;
  assert.ok(Array.isArray(conditions));
  return conditions as Clause[];
}

function orClausesOf(clause: Clause): Clause[] {
  const clauses = clause.$or;
  assert.ok(Array.isArray(clauses));
  return clauses as Clause[];
}

describe('ownerFilter', () => {
  it('matches both the string and ObjectId form of an owner id', () => {
    const oid = new ObjectId();
    const id = oid.toHexString();
    const filter = ownerFilter(id, ['sellerId']);
    const clauses = orClausesOf(filter);
    const sellerClause = clauses[0] as {
      sellerId: { $in: unknown[] };
    };

    assert.equal(clauses.length, 1);
    assert.equal(sellerClause.sellerId.$in.length, 2);
    assert.equal(sellerClause.sellerId.$in[0], id);
    assert.ok(sellerClause.sellerId.$in[1] instanceof ObjectId);
    assert.equal(String(sellerClause.sellerId.$in[1]), id);
  });

  it('supports legacy field aliases', () => {
    const oid = new ObjectId();
    const clauses = orClausesOf(
      ownerFilter(oid.toHexString(), ['buyerId', 'userId']),
    );

    assert.deepEqual(
      clauses.map((clause) => Object.keys(clause)[0]),
      ['buyerId', 'userId'],
    );
  });

  it('rejects an invalid owner id', () => {
    assert.throws(
      () => ownerFilter('not-an-object-id', ['sellerId']),
      (error: unknown) =>
        error instanceof ServiceError && error.status === 400,
    );
  });
});

describe('isOrderOwnedBy', () => {
  const ownerId = new ObjectId();
  const id = ownerId.toHexString();

  it('matches ObjectId and string ids', () => {
    assert.equal(isOrderOwnedBy({ sellerId: ownerId }, ['sellerId'], id), true);
    assert.equal(isOrderOwnedBy({ sellerId: id }, ['sellerId'], id), true);
  });

  it('rejects another owner and supports buyer/userId aliases', () => {
    assert.equal(
      isOrderOwnedBy({ sellerId: new ObjectId() }, ['sellerId'], id),
      false,
    );
    assert.equal(isOrderOwnedBy({}, ['buyerId'], id), false);
    assert.equal(
      isOrderOwnedBy({ userId: ownerId }, ['buyerId', 'userId'], id),
      true,
    );
  });
});

describe('order workflow transitions', () => {
  it('allows valid paid transitions', () => {
    assert.equal(
      getOrderTransitionBlockReason(
        { status: 'pending', paymentStatus: 'paid' },
        'confirm-sale',
      ),
      null,
    );
    assert.equal(
      getOrderTransitionBlockReason(
        { status: 'confirmed', paymentStatus: 'paid' },
        'ship-sale',
      ),
      null,
    );
    assert.equal(
      getOrderTransitionBlockReason(
        { status: 'shipped', paymentStatus: 'paid' },
        'confirm-delivery',
      ),
      null,
    );
  });

  it('blocks invalid statuses and unpaid transitions', () => {
    assert.deepEqual(
      getOrderTransitionBlockReason(
        { status: 'pending', paymentStatus: 'unpaid' },
        'confirm-sale',
      ),
      {
        status: 409,
        message:
          'This order cannot be confirmed because payment status is "unpaid".',
      },
    );
    assert.deepEqual(
      getOrderTransitionBlockReason(
        { status: 'pending', paymentStatus: 'paid' },
        'ship-sale',
      ),
      {
        status: 409,
        message: 'Only confirmed orders can be marked as shipped.',
      },
    );
    assert.deepEqual(
      getOrderTransitionBlockReason(
        { status: 'confirmed', paymentStatus: 'paid' },
        'confirm-delivery',
      ),
      {
        status: 409,
        message: 'Only shipped orders can be marked as delivered.',
      },
    );
    assert.deepEqual(
      getOrderTransitionBlockReason(
        { status: 'confirmed', paymentStatus: 'unpaid' },
        'ship-sale',
      ),
      {
        status: 409,
        message: 'This order has not been paid.',
      },
    );
  });

  it('treats repeated compatible transitions as idempotent', () => {
    assert.equal(
      isOrderTransitionIdempotent({ status: 'confirmed' }, 'confirm-sale'),
      true,
    );
    assert.equal(
      isOrderTransitionIdempotent({ status: 'shipped' }, 'ship-sale'),
      true,
    );
    assert.equal(
      isOrderTransitionIdempotent(
        { status: 'delivered' },
        'confirm-delivery',
      ),
      true,
    );
    assert.equal(
      isOrderTransitionIdempotent({ status: 'pending' }, 'ship-sale'),
      false,
    );
  });
});

describe('buildAdminOrderFilter', () => {
  it('starts with the paid-visible order rule', () => {
    const conditions = conditionsOf(buildAdminOrderFilter({}));

    assert.deepEqual(conditions, [visiblePaidOrdersFilter()]);
  });

  it('applies status, buyer, seller, and user-name search filters', () => {
    const buyerId = new ObjectId();
    const sellerId = new ObjectId();
    const matchedUserId = new ObjectId();

    const conditions = conditionsOf(
      buildAdminOrderFilter({
        status: 'shipped',
        userId: buyerId.toHexString(),
        sellerId: sellerId.toHexString(),
        search: 'Rahim',
        matchedUserIds: [matchedUserId],
      }),
    );

    assert.deepEqual(conditions[0], visiblePaidOrdersFilter());
    assert.deepEqual(conditions[1], { status: 'shipped' });

    const buyerClauses = orClausesOf(conditions[2]);
    const buyerValues = (
      buyerClauses[0] as { buyerId: { $in: unknown[] } }
    ).buyerId.$in;
    assert.equal(buyerValues[0], buyerId.toHexString());
    assert.ok(buyerValues[1] instanceof ObjectId);

    const sellerClauses = orClausesOf(conditions[3]);
    const sellerValues = (
      sellerClauses[0] as { sellerId: { $in: unknown[] } }
    ).sellerId.$in;
    assert.equal(sellerValues[0], sellerId.toHexString());
    assert.ok(sellerValues[1] instanceof ObjectId);

    const searchClauses = orClausesOf(conditions[4]);
    const matchedHex = matchedUserId.toHexString();

    assert.ok(
      searchClauses.some(
        (clause) => clause.title instanceof RegExp,
      ),
    );
    assert.ok(
      searchClauses.some((clause) => {
        const values = (
          clause.buyerId as { $in?: unknown[] } | undefined
        )?.$in;
        return values?.some((value) => String(value) === matchedHex) ?? false;
      }),
    );
    assert.ok(
      searchClauses.some((clause) => {
        const values = (
          clause.sellerId as { $in?: unknown[] } | undefined
        )?.$in;
        return values?.some((value) => String(value) === matchedHex) ?? false;
      }),
    );
  });

  it('validates admin buyer and seller ids', () => {
    assert.throws(
      () => buildAdminOrderFilter({ userId: 'bad-id' }),
      (error: unknown) =>
        error instanceof ServiceError && error.status === 400,
    );
    assert.throws(
      () => buildAdminOrderFilter({ sellerId: 'bad-id' }),
      (error: unknown) =>
        error instanceof ServiceError && error.status === 400,
    );
  });
});

describe('mapAdminOrderStats', () => {
  it('maps total, paid, and per-status counts from an aggregation facet', () => {
    const stats = mapAdminOrderStats({
      total: [{ count: 9 }],
      paid: [{ count: 7 }],
      statuses: [
        { _id: 'pending', count: 1 },
        { _id: 'confirmed', count: 2 },
        { _id: 'shipped', count: 1 },
        { _id: 'delivered', count: 2 },
        { _id: 'cancelled', count: 1 },
        { _id: 'refunded', count: 2 },
      ],
    });

    assert.deepEqual(stats, {
      total: 9,
      paid: 7,
      pending: 1,
      confirmed: 2,
      shipped: 1,
      delivered: 2,
      cancelled: 1,
      refunded: 2,
    });
  });

  it('returns zeros for an empty facet', () => {
    assert.deepEqual(mapAdminOrderStats(undefined), {
      total: 0,
      paid: 0,
      pending: 0,
      confirmed: 0,
      shipped: 0,
      delivered: 0,
      cancelled: 0,
      refunded: 0,
    });

    assert.deepEqual(mapAdminOrderStats({}), {
      total: 0,
      paid: 0,
      pending: 0,
      confirmed: 0,
      shipped: 0,
      delivered: 0,
      cancelled: 0,
      refunded: 0,
    });
  });

  it('derives paid from paymentStatus rather than a non-existent order status', () => {
    const pipeline = adminOrderStatsPipeline();
    const facet = pipeline[0].$facet as Record<string, unknown[]>;

    assert.deepEqual(facet.paid[0], {
      $match: { paymentStatus: 'paid' },
    });
  });
});

describe('getAdminDeliveryBlockReason', () => {
  for (const status of ['pending', 'confirmed', 'shipped']) {
    it(`allows a paid ${status} order`, () => {
      assert.equal(
        getAdminDeliveryBlockReason({ status, paymentStatus: 'paid' }),
        null,
      );
    });
  }

  it('rejects unpaid orders', () => {
    assert.equal(
      getAdminDeliveryBlockReason({
        status: 'shipped',
        paymentStatus: 'unpaid',
      }),
      'Only paid orders can be marked as delivered.',
    );
  });

  for (const status of ['delivered', 'cancelled', 'refunded']) {
    it(`rejects a paid ${status} order`, () => {
      assert.equal(
        getAdminDeliveryBlockReason({ status, paymentStatus: 'paid' }),
        'Only pending, confirmed or shipped paid orders can be marked as delivered.',
      );
    });
  }
});
