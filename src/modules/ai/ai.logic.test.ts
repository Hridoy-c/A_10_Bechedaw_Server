import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ObjectId } from 'mongodb';

import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  approvedListingFilter,
  buildSystemPrompt,
  getMyOrdersParameters,
  myOrdersFilter,
} from './ai.logic.ts';

const USER_ID = '675f2c1a4b6f8a1234567890';

describe('AI listing grounding', () => {
  it('only exposes approved listings and excludes hidden sellers', () => {
    assert.deepEqual(approvedListingFilter(), { status: 'approved' });
    assert.deepEqual(approvedListingFilter(['seller-1']), {
      status: 'approved',
      sellerId: { $nin: ['seller-1'] },
    });
    assert.deepEqual(approvedListingFilter(['seller-1', 'seller-2']), {
      status: 'approved',
      sellerId: { $nin: ['seller-1', 'seller-2'] },
    });
  });

  it('ignores blank hidden-seller entries', () => {
    assert.deepEqual(approvedListingFilter(['', '  ', null, undefined]), {
      status: 'approved',
    });
  });
});

describe('AI order status filtering', () => {
  it('uses the real order and payment status sets separately', () => {
    assert.deepEqual([...ORDER_STATUSES], [
      'pending',
      'confirmed',
      'shipped',
      'delivered',
      'cancelled',
      'refunded',
    ]);
    assert.deepEqual([...PAYMENT_STATUSES], ['unpaid', 'paid', 'failed', 'refunded']);
    assert.equal((ORDER_STATUSES as readonly string[]).includes('paid'), false);
  });

  it('always scopes the order query to the signed-in owner', () => {
    const filter = myOrdersFilter(USER_ID, {});
    assert.deepEqual(filter, {
      $and: [
        {
          $or: [
            { buyerId: { $in: [USER_ID, new ObjectId(USER_ID)] } },
            { userId: { $in: [USER_ID, new ObjectId(USER_ID)] } },
          ],
        },
      ],
    });
  });

  it('puts payment statuses in the paymentStatus field, not status', () => {
    assert.deepEqual(myOrdersFilter(USER_ID, { paymentStatus: 'paid' }).$and[1], {
      paymentStatus: 'paid',
    });
    assert.deepEqual(myOrdersFilter(USER_ID, { status: 'shipped' }).$and[1], {
      status: 'shipped',
    });
    assert.deepEqual(
      myOrdersFilter(USER_ID, { status: 'delivered', paymentStatus: 'paid' }).$and.slice(1),
      [{ status: 'delivered' }, { paymentStatus: 'paid' }],
    );
  });

  it('drops unsupported status values, including paid passed as order status', () => {
    assert.equal(myOrdersFilter(USER_ID, { status: 'paid' }).$and.length, 1);
    assert.equal(myOrdersFilter(USER_ID, { status: 'paid', paymentStatus: 'paid' }).$and.length, 2);
    assert.equal(myOrdersFilter(USER_ID, { paymentStatus: 'shipped' }).$and.length, 1);
  });

  it('exposes separate enums in the get_my_orders tool schema', () => {
    const params = getMyOrdersParameters();
    assert.deepEqual(params.properties.status.enum, [...ORDER_STATUSES]);
    assert.deepEqual(params.properties.paymentStatus.enum, [...PAYMENT_STATUSES]);
  });
});

describe('AI system prompt', () => {
  const prompt = buildSystemPrompt({ id: USER_ID, role: 'buyer' });

  it('describes the real delivery workflow and statuses', () => {
    assert.match(prompt, /Order statuses \(order\.status\): pending, confirmed, shipped, delivered, cancelled, refunded/);
    assert.match(prompt, /Payment statuses \(order\.paymentStatus\): unpaid, paid, failed, refunded/);
    assert.match(prompt, /buyer confirms delivery/i);
    assert.match(prompt, /administrator may also mark an order delivered/i);
    assert.match(prompt, /seller never marks an order delivered/i);
    assert.match(prompt, /pass an order status only in "status"/i);
  });

  it('removes outdated delivery-charge and false status claims', () => {
    assert.doesNotMatch(prompt, /delivery charge/i);
    assert.doesNotMatch(prompt, /after payment the order is "paid"/i);
    assert.doesNotMatch(prompt, /status: pending, paid/i);
  });

  it('describes user-specific get_my_orders access', () => {
    assert.match(prompt, /signed in \(role: buyer\)/);
    assert.match(buildSystemPrompt({ id: USER_ID, role: 'admin' }), /do not call get_my_orders/i);
    assert.match(buildSystemPrompt({ id: USER_ID, role: 'admin' }), /no buyer orders/i);
    assert.match(buildSystemPrompt(null), /not signed in/i);
    assert.match(buildSystemPrompt(null), /do not call get_my_orders/i);
  });
});
