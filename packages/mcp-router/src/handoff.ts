import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ENV_PREFIX, SpecError } from '@openarch3d/spec';

const SIGNATURE_BYTES = 16;

/**
 * F-133: the signing key. A production boot without one fails with a clear message. Development
 * gets a random key, so links simply stop working after a restart.
 */
export function loadSigningKey(env: NodeJS.ProcessEnv = process.env): string {
  const name = `${ENV_PREFIX}SIGNING_KEY`;
  const key = env[name];
  if (key) return key;
  if (env.NODE_ENV === 'production') {
    throw new SpecError('INTERNAL', `${name} must be set when NODE_ENV=production.`, {
      hint: `Set ${name} to a long random secret.`,
      retryable: false,
    });
  }
  return randomBytes(32).toString('hex');
}

export function sign(value: string | Uint8Array, key: string): string {
  return createHmac('sha256', key).update(value).digest().subarray(0, SIGNATURE_BYTES).toString('base64url');
}

export function verify(value: string | Uint8Array, signature: string, key: string): boolean {
  const expected = Buffer.from(sign(value, key));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
