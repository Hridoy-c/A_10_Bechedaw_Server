import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  LISTING_REJECTION_REASON_MAX,
  LISTING_REJECTION_REASON_MIN,
  buildAdminListingModerationPatch,
  parseListingRejectionReason,
  storedRejectionReason,
} from './listing.moderation.logic.ts';

describe('listing rejection reason validation', () => {
  it('requires a meaningful trimmed reason when rejecting', () => {
    assert.equal(parseListingRejectionReason('  Blurry photos  '), 'Blurry photos');
    assert.equal(parseListingRejectionReason(''), null);
    assert.equal(parseListingRejectionReason(null), null);
    assert.equal(parseListingRejectionReason('a'.repeat(LISTING_REJECTION_REASON_MAX)), 'a'.repeat(LISTING_REJECTION_REASON_MAX));
  });

  it('rejects invalid reason types and out-of-range lengths', () => {
    assert.throws(() => parseListingRejectionReason(12), /must be text/);
    assert.throws(
      () => parseListingRejectionReason('a'.repeat(LISTING_REJECTION_REASON_MIN - 1)),
      /at least 3 characters/,
    );
    assert.throws(
      () => parseListingRejectionReason('a'.repeat(LISTING_REJECTION_REASON_MAX + 1)),
      /at most 500 characters/,
    );
  });

  it('treats missing legacy reasons as null', () => {
    assert.equal(storedRejectionReason(undefined), null);
    assert.equal(storedRejectionReason(''), null);
    assert.equal(storedRejectionReason(42), null);
    assert.equal(storedRejectionReason('  Legacy reason  '), 'Legacy reason');
  });
});

describe('admin listing moderation patch', () => {
  it('requires a rejection reason when moving a listing to rejected', () => {
    assert.throws(
      () => buildAdminListingModerationPatch({ currentStatus: 'pending', status: 'rejected' }),
      /A rejection reason is required/,
    );
    assert.throws(
      () =>
        buildAdminListingModerationPatch({
          currentStatus: 'pending',
          status: 'rejected',
          rejectionReason: '  ',
        }),
      /A rejection reason is required/,
    );
  });

  it('stores the trimmed reason and emits a reject notification', () => {
    assert.deepEqual(
      buildAdminListingModerationPatch({
        currentStatus: 'pending',
        status: 'rejected',
        rejectionReason: '  Please add clearer photos. ',
      }),
      {
        patch: { status: 'rejected', rejectionReason: 'Please add clearer photos.' },
        notifyStatus: 'rejected',
        reasonChanged: true,
      },
    );
  });

  it('does not re-notify when a rejected listing keeps the same reason', () => {
    assert.deepEqual(
      buildAdminListingModerationPatch({
        currentStatus: 'rejected',
        currentRejectionReason: 'Blurry photos',
        status: 'rejected',
        rejectionReason: 'Blurry photos',
      }),
      { patch: { status: 'rejected', rejectionReason: 'Blurry photos' }, notifyStatus: undefined, reasonChanged: false },
    );
  });

  it('notifies only when the reason changes on an already rejected listing', () => {
    const result = buildAdminListingModerationPatch({
      currentStatus: 'rejected',
      currentRejectionReason: 'Old reason',
      rejectionReason: 'New reason',
    });
    assert.equal(result.notifyStatus, 'rejected');
    assert.equal(result.reasonChanged, true);
    assert.deepEqual(result.patch, { rejectionReason: 'New reason' });
  });

  it('clears the rejection reason when approving or reopening a listing', () => {
    assert.deepEqual(
      buildAdminListingModerationPatch({
        currentStatus: 'rejected',
        currentRejectionReason: 'Blurry photos',
        status: 'approved',
      }),
      { patch: { status: 'approved', rejectionReason: null }, notifyStatus: 'approved', reasonChanged: true },
    );
    assert.deepEqual(
      buildAdminListingModerationPatch({
        currentStatus: 'rejected',
        currentRejectionReason: 'Blurry photos',
        status: 'pending',
      }),
      { patch: { status: 'pending', rejectionReason: null }, notifyStatus: undefined, reasonChanged: true },
    );
  });

  it('does not add a reason field for legacy non-rejected listings', () => {
    assert.deepEqual(
      buildAdminListingModerationPatch({ currentStatus: 'pending', status: 'approved' }),
      { patch: { status: 'approved' }, notifyStatus: 'approved', reasonChanged: false },
    );
  });

  it('rejects a reason on a non-rejected listing and invalid statuses', () => {
    assert.throws(
      () =>
        buildAdminListingModerationPatch({
          currentStatus: 'pending',
          status: 'approved',
          rejectionReason: 'Not allowed',
        }),
      /only be set for a rejected listing/,
    );
    assert.throws(
      () => buildAdminListingModerationPatch({ currentStatus: 'pending', status: 'archived' }),
      /Invalid listing status/,
    );
  });

  it('does not allow sold listings to be reopened', () => {
    assert.throws(
      () => buildAdminListingModerationPatch({ currentStatus: 'sold', status: 'approved' }),
      /Sold listings cannot be reopened/,
    );
  });
});
