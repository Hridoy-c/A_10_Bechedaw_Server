import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ObjectId } from 'mongodb';

import {
  PAYMENT_RECEIPT_NOTICE,
  buyerPaidOrdersFilter,
  formatBuyerPayment,
  formatPaymentReceipt,
} from './payment.history.logic.ts';

const BUYER_ID = '675f2c1a4b6f8a1234567890';
const ORDER_ID = new ObjectId('675f2c1a4b6f8a12345678aa');

describe('buyer payment history ownership and paid-only filter', () => {
  it('scopes orders to the buyer and requires paymentStatus paid', () => {
    assert.deepEqual(buyerPaidOrdersFilter(BUYER_ID), {
      $and: [
        {
          $or: [
            { buyerId: { $in: [BUYER_ID, new ObjectId(BUYER_ID)] } },
            { userId: { $in: [BUYER_ID, new ObjectId(BUYER_ID)] } },
          ],
        },
        { paymentStatus: 'paid' },
      ],
    });
  });

  it('refuses to build an unscoped query for invalid buyer ids', () => {
    assert.throws(() => buyerPaidOrdersFilter('bad-id'), /Invalid id/);
  });
});

describe('buyer payment formatting', () => {
  it('builds safe paid-only history rows from existing order and payment records', () => {
    const row = formatBuyerPayment(
      {
        _id: ORDER_ID,
        title: '  Canon EOS 700D ',
        total: 42000,
        currency: 'BDT',
        status: 'confirmed',
        paymentStatus: 'paid',
        createdAt: new Date('2026-12-20T10:00:00.000Z'),
        paidAt: new Date('2026-12-20T10:05:00.000Z'),
        deliveryCharge: 120,
      },
      {
        _id: 'payment-1',
        status: 'paid',
        method: 'stripe',
        amount: 42000,
        buyerId: BUYER_ID,
        gatewayResponse: { clientSecret: 'secret', paymentIntentId: 'pi_123' },
      },
    );

    assert.equal(row.orderId, ORDER_ID.toString());
    assert.equal(row.orderCode, 'ORD-345678AA');
    assert.equal(row.receiptNumber, 'RCPT-345678AA');
    assert.equal(row.title, 'Canon EOS 700D');
    assert.equal(row.amount, 42000);
    assert.equal(row.currency, 'bdt');
    assert.equal(row.method, 'stripe');
    assert.equal(row.status, 'paid');
    assert.equal(row.orderStatus, 'confirmed');
    assert.equal(row.receiptAvailable, true);
    assert.equal('gatewayResponse' in row, false);
    assert.equal(JSON.stringify(row).includes('clientSecret'), false);
  });

  it('exposes only a safe https hosted receipt URL', () => {
    const baseOrder = {
      _id: ORDER_ID,
      total: 1000,
      paymentStatus: 'paid',
      status: 'pending',
    };
    const safe = formatBuyerPayment({
      ...baseOrder,
      hostedReceiptUrl: 'https://pay.stripe.com/receipts/acct_123/test',
    });
    assert.equal(safe.hostedReceiptUrl, 'https://pay.stripe.com/receipts/acct_123/test');

    const fromPayment = formatBuyerPayment(baseOrder, {
      receiptUrl: 'https://receipt.example.com/abc',
    });
    assert.equal(fromPayment.hostedReceiptUrl, 'https://receipt.example.com/abc');

    for (const unsafe of [
      'http://pay.stripe.com/receipts/acct_123',
      'javascript:alert(1)',
      'not a url',
      'https://example.com/' + 'a'.repeat(2100),
    ]) {
      const result = formatBuyerPayment({ ...baseOrder, hostedReceiptUrl: unsafe });
      assert.equal('hostedReceiptUrl' in result, false, unsafe.slice(0, 30));
    }
  });
});

describe('paid receipt summary', () => {
  it('never claims to be a downloadable PDF', () => {
    const receipt = formatPaymentReceipt(
      {
        _id: ORDER_ID,
        title: 'Study desk',
        total: 8500,
        currency: 'bdt',
        status: 'delivered',
        paymentStatus: 'paid',
        paidAt: new Date('2026-12-21T08:30:00.000Z'),
        delivery: { name: 'Ayesha Rahman', city: 'Dhaka', phone: '+8801700000000' },
        hostedReceiptUrl: 'https://pay.stripe.com/receipts/test',
      },
      { status: 'paid', method: 'stripe', gatewayResponse: { secret: 'hidden' } },
    );

    assert.equal(receipt.receiptType, 'payment_summary');
    assert.equal(receipt.downloadable, false);
    assert.equal(receipt.notice, PAYMENT_RECEIPT_NOTICE);
    assert.match(receipt.notice, /not a downloadable PDF/i);
    assert.equal(receipt.buyerName, 'Ayesha Rahman');
    assert.equal(receipt.deliveryCity, 'Dhaka');
    assert.equal(receipt.hostedReceiptUrl, 'https://pay.stripe.com/receipts/test');
    assert.equal(receipt.amount, 8500);
    assert.equal(receipt.receiptNumber, 'RCPT-345678AA');
    assert.equal(JSON.stringify(receipt).includes('hidden'), false);
    assert.equal(JSON.stringify(receipt).includes('+8801700000000'), false);
  });

  it('handles missing payment records and legacy delivery fields', () => {
    const receipt = formatPaymentReceipt({
      _id: ORDER_ID,
      title: 'Phone',
      total: 'not-a-number',
      status: 'pending',
      paymentStatus: 'paid',
      delivery: { fullName: 'Legacy Buyer' },
    });
    assert.equal(receipt.amount, 0);
    assert.equal(receipt.buyerName, 'Legacy Buyer');
    assert.equal(receipt.deliveryCity, null);
    assert.equal(receipt.hostedReceiptUrl, null);
    assert.equal(receipt.method, 'stripe');
    assert.equal(receipt.currency, 'bdt');
  });
});
