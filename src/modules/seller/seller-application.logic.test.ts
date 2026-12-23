import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ServiceError } from '../../lib/admin-helpers.ts';
import {
  getSellerApplicationEligibilityError,
  isDuplicateEmailApplication,
  resolveSellerApplicationStatus,
  sellerApplicationOwnerFilter,
  validateSellerApplicationInput,
} from './seller-application.logic.ts';

function isServiceError(status: number, message?: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof ServiceError);
    assert.equal(error.status, status);
    if (message) assert.match(error.message, message);
    return true;
  };
}

const validPayload = {
  businessName: 'Rahim Electronics',
  businessDescription: 'We sell tested pre-owned phones and accessories.',
  businessAddress: 'Dhanmondi, Dhaka',
  phone: '+8801712345678',
  nidNumber: '1234567890',
  termsAccepted: true,
};

describe('resolveSellerApplicationStatus', () => {
  it('gives bans and suspensions precedence over stored statuses', () => {
    assert.equal(
      resolveSellerApplicationStatus({
        sellerStatus: 'approved',
        banned: true,
      }),
      'banned',
    );
    assert.equal(
      resolveSellerApplicationStatus({
        sellerStatus: 'pending',
        sellerSuspended: true,
      }),
      'suspended',
    );
  });

  it('uses the account status and falls back to the application status', () => {
    assert.equal(
      resolveSellerApplicationStatus({ sellerStatus: 'approved' }),
      'approved',
    );
    assert.equal(
      resolveSellerApplicationStatus(
        { sellerStatus: 'none' },
        'rejected',
      ),
      'none',
    );
    assert.equal(
      resolveSellerApplicationStatus({}, 'pending'),
      'pending',
    );
    assert.equal(resolveSellerApplicationStatus({}), 'none');
  });
});

describe('seller application eligibility', () => {
  it('allows a buyer with no existing application to apply', () => {
    assert.equal(
      getSellerApplicationEligibilityError(
        { role: 'user', sellerStatus: 'none' },
        null,
      ),
      null,
    );
  });

  it('blocks admin, banned and suspended accounts', () => {
    assert.deepEqual(
      getSellerApplicationEligibilityError({ role: 'admin' }, null),
      {
        status: 403,
        message: 'Admin accounts cannot apply to become sellers.',
      },
    );
    assert.equal(
      getSellerApplicationEligibilityError({ role: 'user', banned: true }, null)
        ?.status,
      403,
    );
    assert.equal(
      getSellerApplicationEligibilityError(
        { role: 'seller', sellerSuspended: true },
        null,
      )?.status,
      403,
    );
  });

  it('blocks approved sellers from applying again', () => {
    assert.equal(
      getSellerApplicationEligibilityError(
        { role: 'seller', sellerStatus: 'approved' },
        null,
      )?.status,
      409,
    );
  });

  it('blocks duplicate pending applications', () => {
    assert.deepEqual(
      getSellerApplicationEligibilityError(
        { role: 'seller', sellerStatus: 'pending' },
        { userId: 'user-1', status: 'pending' },
      ),
      {
        status: 409,
        message: 'A seller application is already pending.',
      },
    );
  });

  it('allows rejected applicants to resubmit', () => {
    assert.equal(
      getSellerApplicationEligibilityError(
        { role: 'seller', sellerStatus: 'rejected' },
        { userId: 'user-1', status: 'rejected' },
      ),
      null,
    );
  });

  it('allows a pending seller signup without an application document to complete it', () => {
    // Registration can leave the account pending if the application POST fails.
    assert.equal(
      getSellerApplicationEligibilityError(
        { role: 'seller', sellerStatus: 'pending' },
        null,
      ),
      null,
    );
  });
});

describe('seller application ownership filters', () => {
  it('scopes every lookup to the authenticated user id', () => {
    assert.deepEqual(sellerApplicationOwnerFilter('user-1'), {
      userId: 'user-1',
    });
  });

  it('rejects a missing owner id', () => {
    assert.throws(
      () => sellerApplicationOwnerFilter('   '),
      isServiceError(404),
    );
  });

  it('detects another applicant using the same email', () => {
    assert.equal(
      isDuplicateEmailApplication(
        { userId: 'user-2', email: 'Seller@Example.com' },
        'user-1',
        'seller@example.com',
      ),
      true,
    );
    assert.equal(
      isDuplicateEmailApplication(
        { userId: 'user-1', email: 'seller@example.com' },
        'user-1',
        'seller@example.com',
      ),
      false,
    );
    assert.equal(
      isDuplicateEmailApplication(null, 'user-1', 'seller@example.com'),
      false,
    );
  });
});

describe('validateSellerApplicationInput', () => {
  it('normalizes a valid application payload', () => {
    assert.deepEqual(
      validateSellerApplicationInput({
        ...validPayload,
        businessName: '  Rahim Electronics  ',
        nidNumber: '',
      }),
      {
        businessName: 'Rahim Electronics',
        businessDescription: validPayload.businessDescription,
        address: validPayload.businessAddress,
        phone: validPayload.phone,
        nidNumber: null,
      },
    );
  });

  it('accepts the address alias and optional NID', () => {
    const { businessAddress: _businessAddress, ...withoutBusinessAddress } =
      validPayload;
    void _businessAddress;
    const normalized = validateSellerApplicationInput({
      ...withoutBusinessAddress,
      address: 'Mirpur, Dhaka',
    });
    assert.equal(normalized.address, 'Mirpur, Dhaka');
  });

  it('rejects short required fields and missing terms acceptance', () => {
    assert.throws(
      () =>
        validateSellerApplicationInput({
          ...validPayload,
          businessName: 'A',
        }),
      isServiceError(400, /Business name/),
    );
    assert.throws(
      () =>
        validateSellerApplicationInput({
          ...validPayload,
          businessDescription: 'too short',
        }),
      isServiceError(400, /Business description/),
    );
    assert.throws(
      () =>
        validateSellerApplicationInput({
          ...validPayload,
          termsAccepted: false,
        }),
      isServiceError(400, /terms/i),
    );
  });

  it('rejects an overly long optional NID', () => {
    assert.throws(
      () =>
        validateSellerApplicationInput({
          ...validPayload,
          nidNumber: '1'.repeat(51),
        }),
      isServiceError(400, /NID number/),
    );
  });
});
