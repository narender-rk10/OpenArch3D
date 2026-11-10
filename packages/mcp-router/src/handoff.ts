import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { decode, encode } from '@msgpack/msgpack';
import { ENV_PREFIX, SpecError, validateBuilding, type BuildingSpec } from '@openarch3d/spec';

/** F-081's budget for a link that fits in a URL fragment. */
export const FRAGMENT_BUDGET = 2000;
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

/** F-081: spec → msgpack → gzip → base64url, then a signature. @deterministic */
export function encodeState(spec: BuildingSpec, key: string, extra?: Record<string, unknown>): string {
  const packed = gzipSync(encode({ spec, ...(extra ? { extra } : {}) }), { level: 9 }).toString('base64url');
  return `${packed}.${sign(packed, key)}`;
}

/** @throws SpecError SPEC_INVALID when the fragment was tampered with or holds no valid spec */
export function decodeState(fragment: string, key: string): { spec: BuildingSpec; extra?: Record<string, unknown> } {
  const reject = (message: string) =>
    new SpecError('SPEC_INVALID', message, { hint: 'Ask for a new link. This one was changed or is corrupt.' });
  const [packed, signature] = fragment.replace(/^#?s=/, '').split('.');
  if (!packed || !signature || !verify(packed, signature, key)) throw reject('The handoff link failed its signature check.');
  let state: { spec?: unknown; extra?: Record<string, unknown> };
  try {
    state = decode(gunzipSync(Buffer.from(packed, 'base64url'))) as typeof state;
  } catch {
    throw reject('The handoff link could not be decoded.');
  }
  const result = validateBuilding(state.spec);
  if (!result.spec) throw reject('The handoff link holds an invalid spec.');
  return { spec: result.spec, ...(state.extra ? { extra: state.extra } : {}) };
}

/** A link with state in the fragment, so servers never log it. Too long falls back to an id. */
export function handoffLink(base: string, spec: BuildingSpec, key: string): { url: string; form: 'fragment' | 'id' } {
  const encoded = encodeState(spec, key);
  if (encoded.length < FRAGMENT_BUDGET) return { url: `${base}#s=${encoded}`, form: 'fragment' };
  return { url: `${base}#id=${spec.specId}.${sign(spec.specId, key)}`, form: 'id' };
}
