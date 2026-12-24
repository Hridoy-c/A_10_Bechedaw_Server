import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ObjectId } from 'mongodb';

import {
  NOTIFICATION_MAX_PAGE_SIZE,
  NOTIFICATION_PAGE_SIZE,
  NOTIFICATION_TYPES,
  formatNotification,
  notificationDedupeKey,
  notificationOwnerFilter,
  parseNotificationQuery,
} from './notification.logic.ts';
import { orderCode } from './notification.events.ts';

const USER_ID = '675f2c1a4b6f8a1234567890';

describe('notification ownership and query rules', () => {
  it('scopes every query to the owner stored as string or ObjectId', () => {
    assert.deepEqual(notificationOwnerFilter(USER_ID), {
      $or: [{ userId: { $in: [USER_ID, new ObjectId(USER_ID)] } }],
    });
  });

  it('rejects invalid owner ids instead of building a wide query', () => {
    assert.throws(() => notificationOwnerFilter('not-an-object-id'), /Invalid id/);
  });

  it('normalizes notification pagination and clamps page size', () => {
    assert.deepEqual(parseNotificationQuery({}), {
      page: 1,
      limit: NOTIFICATION_PAGE_SIZE,
      skip: 0,
      unreadOnly: false,
    });
    assert.deepEqual(parseNotificationQuery({ page: '3', limit: '500', unread: 'true' }), {
      page: 3,
      limit: NOTIFICATION_MAX_PAGE_SIZE,
      skip: (3 - 1) * NOTIFICATION_MAX_PAGE_SIZE,
      unreadOnly: true,
    });
    assert.deepEqual(parseNotificationQuery({ page: '-1', limit: '0' }), {
      page: 1,
      limit: NOTIFICATION_PAGE_SIZE,
      skip: 0,
      unreadOnly: false,
    });
  });
});

describe('notification deduplication keys', () => {
  it('produces stable keys for retried webhook events', () => {
    assert.equal(notificationDedupeKey('order-paid', 'order-1'), 'order-paid:order-1');
    assert.equal(notificationDedupeKey(' order-paid ', ' order-1 '), 'order-paid:order-1');
    assert.equal(
      notificationDedupeKey('order-paid', 'order-1', 'seller'),
      'order-paid:order-1:seller',
    );
  });

  it('keeps different event scopes distinct and bounds key length', () => {
    assert.notEqual(notificationDedupeKey('order-paid', 'order-1'), notificationDedupeKey('order-shipped', 'order-1'));
    assert.equal(notificationDedupeKey('scope', 'x'.repeat(300)).length, 200);
  });
});

describe('notification serialization and event coverage', () => {
  it('covers the required seller, listing, order and payment events', () => {
    for (const type of [
      'seller_application_approved',
      'seller_application_rejected',
      'seller_application_suspended',
      'listing_approved',
      'listing_rejected',
      'order_paid',
      'order_shipped',
      'order_delivered',
      'order_refunded',
      'payment_refunded',
    ] as const) {
      assert.ok((NOTIFICATION_TYPES as readonly string[]).includes(type), type);
    }
  });

  it('formats legacy and unknown records safely', () => {
    const view = formatNotification({
      _id: new ObjectId('675f2c1a4b6f8a1234567899'),
      type: 'unknown_type',
      title: 'Title',
      message: 'Message',
      href: '   ',
      readAt: new Date('2026-12-24T10:00:00.000Z'),
      createdAt: new Date('2026-12-24T09:00:00.000Z'),
    });
    assert.equal(view.id, '675f2c1a4b6f8a1234567899');
    assert.equal(view.type, 'order_cancelled');
    assert.equal(view.href, null);
    assert.equal(view.read, true);
    assert.equal(view.message, 'Message');
  });

  it('marks unread records and keeps valid hrefs', () => {
    const view = formatNotification({
      _id: 'n1',
      type: 'listing_rejected',
      title: 'Listing rejected',
      message: 'Reason: blurry photos',
      href: '/dashboard/seller/listings',
      readAt: null,
      createdAt: null,
    });
    assert.equal(view.read, false);
    assert.equal(view.href, '/dashboard/seller/listings');
    assert.equal(view.type, 'listing_rejected');
  });

  it('builds order codes from the order id suffix', () => {
    assert.equal(orderCode('675f2c1a4b6f8a1234567890'), 'ORD-34567890');
  });
});
