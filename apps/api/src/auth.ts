import { createHash, timingSafeEqual } from 'node:crypto';

export interface ApiKeyConfig {
  /** Label for the key's owner. Used to identify the client (e.g. for rate limiting); never secret. */
  name: string;
  /** The secret. Never logged, never echoed in an error. */
  key: string;
}

const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
/** Long enough that guessing is infeasible; generate with e.g. `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`. */
const KEY_RE = /^[A-Za-z0-9._~-]{24,128}$/;

/**
 * Parse `name=key,name2=key2` (the API_KEYS environment variable).
 *
 * Empty or undefined means "no keys": authentication is then off. Anything malformed throws, so a typo
 * can never silently leave the API open or weakly protected. Error messages name the entry but never the key.
 */
export function parseApiKeys(spec: string | undefined): ApiKeyConfig[] {
  if (spec === undefined || spec.trim() === '') return [];

  const keys: ApiKeyConfig[] = [];
  const names = new Set<string>();
  const secrets = new Set<string>();
  spec.split(',').forEach((raw, index) => {
    const entry = raw.trim();
    if (entry === '') return; // tolerate a trailing comma
    const at = `API_KEYS entry ${index + 1}`;
    const eq = entry.indexOf('=');
    if (eq < 0) throw new Error(`${at}: expected name=key`);
    const name = entry.slice(0, eq).trim();
    const key = entry.slice(eq + 1).trim();
    if (!NAME_RE.test(name)) throw new Error(`${at}: name must be 1-32 characters of A-Z a-z 0-9 _ -`);
    if (!KEY_RE.test(key)) {
      throw new Error(`${at} ("${name}"): key must be 24-128 characters of A-Z a-z 0-9 . _ ~ -`);
    }
    if (names.has(name)) throw new Error(`${at}: duplicate name "${name}"`);
    if (secrets.has(key)) throw new Error(`${at} ("${name}"): this key is already used by another entry`);
    names.add(name);
    secrets.add(key);
    keys.push({ name, key });
  });
  return keys;
}

const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * Build a function that maps a presented key to the owner's name, or null when it matches none.
 * Compares fixed-length digests in constant time and always checks every key, so timing reveals nothing
 * about which key (or how much of one) was right.
 */
export function createAuthenticator(keys: readonly ApiKeyConfig[]): (presented: string | undefined) => string | null {
  const known = keys.map((k) => ({ name: k.name, digest: sha256(k.key) }));
  return (presented) => {
    if (presented === undefined || presented === '') return null;
    const digest = sha256(presented);
    let match: string | null = null;
    for (const k of known) {
      if (timingSafeEqual(digest, k.digest) && match === null) match = k.name;
    }
    return match;
  };
}

/**
 * The key a request presents: `Authorization: Bearer <key>`, else `X-API-Key: <key>`.
 * If an Authorization header is present it wins, and anything but a well-formed Bearer token counts as an
 * invalid key (an empty string), rather than falling back to X-API-Key.
 */
export function extractApiKey(headers: { get(name: string): string | null }): string | undefined {
  const authorization = headers.get('authorization');
  if (authorization !== null) return /^Bearer\s+(\S+)$/i.exec(authorization.trim())?.[1] ?? '';
  const xApiKey = headers.get('x-api-key')?.trim();
  return xApiKey === undefined || xApiKey === '' ? undefined : xApiKey;
}
