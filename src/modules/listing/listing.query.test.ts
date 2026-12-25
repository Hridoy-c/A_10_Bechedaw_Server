import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ObjectId } from 'mongodb';

import { ServiceError } from '../../lib/admin-helpers.ts';
import {
  categoryListingCountMap,
  categoryListingCountsPipeline,
  confirmedOrderFilter,
  listingViewFilter,
  listingViewIncrement,
  ownedListingFilter,
  publicListingMatch,
  publicListingSortSpec,
  sellerEditReviewPatch,
} from './listing.query.ts';

const LISTING_ID = '507f1f77bcf86cd799439011';
const SELLER_ID = '507f1f77bcf86cd799439012';
const OTHER_SELLER_ID = '507f1f77bcf86cd799439013';

describe('public listing visibility, counts and sorting', () => {
  it('counts only approved listings from visible sellers', () => {
    assert.deepEqual(publicListingMatch(), { status: 'approved' });

    const hiddenId = new ObjectId(SELLER_ID);
    assert.deepEqual(publicListingMatch([hiddenId, SELLER_ID]), {
      status: 'approved',
      sellerId: { $nin: [hiddenId, SELLER_ID] },
    });
  });

  it('builds category count aggregation over public listings only', () => {
    const hiddenId = new ObjectId(SELLER_ID);
    const pipeline = categoryListingCountsPipeline([hiddenId]);

    assert.deepEqual(pipeline[0], {
      $match: { status: 'approved', sellerId: { $nin: [hiddenId] } },
    });
    assert.deepEqual(pipeline[1], {
      $group: {
        _id: { $toString: '$categoryId' },
        count: { $sum: 1 },
      },
    });
  });

  it('maps category count rows safely', () => {
    const counts = categoryListingCountMap([
      { _id: 'cat-1', count: 4 },
      { _id: ' cat-2 ', count: 2.9 },
      { _id: 'cat-zero', count: 0 },
      { _id: 'cat-negative', count: -3 },
      { _id: 'cat-bad', count: 'not-a-number' },
      { _id: '', count: 9 },
      { count: 5 },
    ]);

    assert.equal(counts.get('cat-1'), 4);
    assert.equal(counts.get('cat-2'), 2);
    assert.equal(counts.size, 2);
    assert.equal(categoryListingCountMap(null).size, 0);
  });

  it('sorts popularity by descending views with deterministic tie-breaker', () => {
    assert.deepEqual(publicListingSortSpec('views'), {
      views: -1,
      _id: -1,
    });
    assert.deepEqual(publicListingSortSpec('price-asc'), {
      price: 1,
      _id: -1,
    });
    assert.deepEqual(publicListingSortSpec('newest'), {
      createdAt: -1,
      _id: -1,
    });
  });
});

describe('listing view tracking', () => {
  it('increments views by one for approved or sold visible listings only', () => {
    const id = new ObjectId(LISTING_ID);
    const hiddenId = new ObjectId(SELLER_ID);

    assert.deepEqual(listingViewFilter(id), {
      _id: id,
      status: { $in: ['approved', 'sold'] },
    });
    assert.deepEqual(listingViewFilter(id, [hiddenId, SELLER_ID]), {
      _id: id,
      status: { $in: ['approved', 'sold'] },
      sellerId: { $nin: [hiddenId, SELLER_ID] },
    });
    assert.deepEqual(listingViewIncrement(), { $inc: { views: 1 } });
  });
});

describe('seller listing ownership and resubmission', () => {
  it('scopes listing lookups to the authenticated seller and valid id', () => {
    const filter = ownedListingFilter(SELLER_ID, LISTING_ID);
    const clauses = filter.$and as Record<string, unknown>[];

    assert.equal(clauses.length, 2);
    assert.deepEqual(clauses[0], { _id: new ObjectId(LISTING_ID) });
    assert.deepEqual(clauses[1], {
      $or: [
        {
          sellerId: {
            $in: [SELLER_ID, new ObjectId(SELLER_ID)],
          },
        },
      ],
    });
    assert.equal(JSON.stringify(filter).includes(OTHER_SELLER_ID), false);
  });

  it('rejects an invalid listing id before querying ownership', () => {
    assert.throws(
      () => ownedListingFilter(SELLER_ID, 'not-an-object-id'),
      (error: unknown) =>
        error instanceof ServiceError &&
        error.status === 400 &&
        error.message === 'Invalid id.',
    );
  });

  it('sends approved and rejected edits back to pending, clears featured and the rejection reason', () => {
    assert.deepEqual(sellerEditReviewPatch('rejected'), {
      status: 'pending',
      isFeatured: false,
      rejectionReason: null,
    });
    assert.deepEqual(sellerEditReviewPatch('approved'), {
      status: 'pending',
      isFeatured: false,
      rejectionReason: null,
    });
    assert.deepEqual(sellerEditReviewPatch('pending'), {});
    assert.deepEqual(sellerEditReviewPatch('sold'), {});
  });
});

describe('existing order restrictions', () => {
  it('locks listings referenced by paid, active or completed orders', () => {
    const filter = confirmedOrderFilter(LISTING_ID);
    const [statusClause, referenceClause] = filter.$and as Record<
      string,
      unknown
    >[];
    const statusBranches = statusClause.$or as Array<
      Record<string, unknown>
    >;
    const statuses = (
      statusBranches[0].status as { $in: string[] }
    ).$in;

    for (const status of [
      'paid',
      'confirmed',
      'completed',
      'processing',
      'shipped',
      'delivered',
    ]) {
      assert.ok(statuses.includes(status));
    }
    for (const status of ['pending', 'cancelled', 'refunded']) {
      assert.equal(statuses.includes(status), false);
    }

    assert.deepEqual(statusBranches[1], {
      status: 'pending',
      paymentStatus: 'paid',
    });

    const ids = { $in: [LISTING_ID, new ObjectId(LISTING_ID)] };
    assert.deepEqual(referenceClause.$or, [
      { listingId: ids },
      { 'items.listingId': ids },
      { 'item.listingId': ids },
      { listing: ids },
      { 'items.listing': ids },
    ]);
  });

  it('rejects an invalid listing id when checking orders', () => {
    assert.throws(
      () => confirmedOrderFilter('bad-id'),
      (error: unknown) =>
        error instanceof ServiceError && error.status === 400,
    );
  });
});
