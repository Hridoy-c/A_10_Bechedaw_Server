export type EnvMap = Record<string, string | undefined>;

/**
 * The API cannot operate safely without these values. Optional values such as
 * GEMINI_API_KEY are validated by the feature that needs them (the assistant
 * returns 503 when it is not configured).
 */
export const REQUIRED_ENV_VARS = [
  'MONGODB_URI',
  'AUTH_URL',
  'CLIENT_URL',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
] as const;

export const OPTIONAL_ENV_VARS = [
  'PORT',
  'NODE_ENV',
  'TRUST_PROXY',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
] as const;

export type RequiredEnvVar = (typeof REQUIRED_ENV_VARS)[number];

export type EnvValidation = {
  ok: boolean;
  missing: string[];
};

function valueOf(env: EnvMap, key: string): string {
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Returns the required variables that are absent or blank. */
export function missingEnvVars(env: EnvMap = process.env): string[] {
  return REQUIRED_ENV_VARS.filter((key) => !valueOf(env, key));
}

export function validateEnv(env: EnvMap = process.env): EnvValidation {
  const missing = missingEnvVars(env);
  return { ok: missing.length === 0, missing };
}

/** Fails fast with a clear list of variable names and never prints values. */
export function assertRequiredEnv(env: EnvMap = process.env): void {
  const result = validateEnv(env);
  if (!result.ok) {
    throw new Error(
      `Missing required environment variables: ${result.missing.join(', ')}`,
    );
  }
}

export function requireEnvValue(key: string, env: EnvMap = process.env): string {
  const value = valueOf(env, key);
  if (!value) {
    throw new Error(`${key} is required.`);
  }
  return value;
}
