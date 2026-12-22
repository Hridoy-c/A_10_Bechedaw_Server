import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  getListingSnapshot,
  isBannedAccount,
} from './payment.logic.ts';

describe('isBannedAccount', () => {
  it('uses the real banned field', () => {
    assert.equal(isBannedAccount({ banned: true }), true);
    assert.equal(isBannedAccount({ banned: false }), false);
    assert.equal(isBannedAccount({}), false);
    assert.equal(isBannedAccount(null), false);
    assert.equal(isBannedAccount(undefined), false);
  });

  it('does not treat the obsolete isBanned field as a ban', () => {
    const legacyTypo = { isBanned: true } as { banned?: unknown };
    assert.equal(isBannedAccount(legacyTypo), false);
  });
});

describe('getListingSnapshot', () => {
  it('saves a trimmed title and the first valid HTTP(S) image', () => {
    assert.deepEqual(
      getListingSnapshot({
        title: '  Canon EOS 700D  ',
        images: [
          '/relative-image.jpg',
          '  https://res.cloudinary.com/demo/image/upload/camera.jpg  ',
          'https://example.com/second.jpg',
        ],
      }),
      {
        title: 'Canon EOS 700D',
        image: 'https://res.cloudinary.com/demo/image/upload/camera.jpg',
      },
    );
  });

  it('returns null when no valid image URL exists', () => {
    assert.equal(
      getListingSnapshot({
        title: 'Desk lamp',
        images: ['', 'data:image/png;base64,abc'],
      }).image,
      null,
    );
    assert.equal(
      getListingSnapshot({ title: 'Desk lamp', images: 'not-an-array' }).image,
      null,
    );
    assert.equal(getListingSnapshot({ title: 'Desk lamp' }).image, null);
  });

  it('falls back to a safe title when the listing title is missing or blank', () => {
    assert.equal(getListingSnapshot({ images: [] }).title, 'Bechedaw Listing');
    assert.equal(getListingSnapshot({ title: '   ' }).title, 'Bechedaw Listing');
    assert.equal(getListingSnapshot({ title: 123 }).title, 'Bechedaw Listing');
  });
});
