import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getSellerAccessError } from './authorization.ts';

describe('approved seller authorization', () => {
  it('allows only active approved sellers', () => {
    assert.equal(
      getSellerAccessError({
        role: 'seller',
        sellerStatus: 'approved',
        sellerSuspended: false,
      }),
      null,
    );
  });

  it('blocks buyers, admins and pending or rejected sellers', () => {
    assert.deepEqual(
      getSellerAccessError({ role: 'user', sellerStatus: 'none' }),
      { status: 403, message: 'Seller access required.' },
    );
    assert.deepEqual(
      getSellerAccessError({ role: 'admin' }),
      { status: 403, message: 'Seller access required.' },
    );
    assert.deepEqual(
      getSellerAccessError({ role: 'seller', sellerStatus: 'pending' }),
      { status: 403, message: 'Approved seller access required.' },
    );
    assert.deepEqual(
      getSellerAccessError({ role: 'seller', sellerStatus: 'rejected' }),
      { status: 403, message: 'Approved seller access required.' },
    );
  });

  it('blocks suspended approved sellers', () => {
    assert.deepEqual(
      getSellerAccessError({
        role: 'seller',
        sellerStatus: 'approved',
        sellerSuspended: true,
      }),
      { status: 403, message: 'This seller account is suspended.' },
    );
  });
});
