import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  OPTIONAL_ENV_VARS,
  REQUIRED_ENV_VARS,
  assertRequiredEnv,
  missingEnvVars,
  requireEnvValue,
  validateEnv,
} from './env.ts';

const completeEnv = Object.fromEntries(
  REQUIRED_ENV_VARS.map((key) => [key, `test-${key.toLowerCase()}`]),
);

describe('environment validation', () => {
  it('lists every missing required variable without exposing values', () => {
    const result = validateEnv({});
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, [...REQUIRED_ENV_VARS]);
  });

  it('treats blank and whitespace-only values as missing', () => {
    const env = { ...completeEnv, STRIPE_SECRET_KEY: '   ', MONGODB_URI: '' };
    assert.deepEqual(missingEnvVars(env), ['MONGODB_URI', 'STRIPE_SECRET_KEY']);
    assert.equal(validateEnv(env).ok, false);
  });

  it('passes when all required variables have non-blank values', () => {
    assert.deepEqual(validateEnv(completeEnv), { ok: true, missing: [] });
    assert.doesNotThrow(() => assertRequiredEnv(completeEnv));
  });

  it('keeps optional Gemini configuration out of the required list', () => {
    assert.ok(!(REQUIRED_ENV_VARS as readonly string[]).includes('GEMINI_API_KEY'));
    assert.ok((OPTIONAL_ENV_VARS as readonly string[]).includes('GEMINI_API_KEY'));
    assert.equal(validateEnv({ ...completeEnv, GEMINI_API_KEY: undefined }).ok, true);
  });

  it('assertRequiredEnv throws with variable names but never values', () => {
    const secret = 'sk_test_should_not_leak';
    const env = { ...completeEnv, STRIPE_SECRET_KEY: secret };
    delete (env as Record<string, string | undefined>).CLOUDINARY_API_KEY;
    assert.throws(
      () => assertRequiredEnv(env),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /CLOUDINARY_API_KEY/);
        assert.ok(!error.message.includes(secret));
        assert.ok(!error.message.includes('test-stripe_secret_key'));
        return true;
      },
    );
  });

  it('requireEnvValue returns trimmed values or throws the variable name', () => {
    assert.equal(requireEnvValue('GEMINI_MODEL', { GEMINI_MODEL: '  gemini-test ' }), 'gemini-test');
    assert.throws(() => requireEnvValue('PORT', {}), /PORT is required\./);
  });
});
