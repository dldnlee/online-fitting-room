import { describe, expect, it } from 'vitest';
import { SAMPLE_PRODUCTS } from '@fitting-room/fit-engine';
import { createApp, type AppOptions } from './app';

const KEY_A = 'key-alpha-0123456789abcdef01';
const KEY_B = 'key-bravo-0123456789abcdef01';
const KEYS = [
  { name: 'acme', key: KEY_A },
  { name: 'demo', key: KEY_B },
];

const tee = SAMPLE_PRODUCTS.find((p) => p.id === 'basic-tee')!.chart;
const fitBody = { body: { chest: 96 }, chart: tee };

/** An app with a controllable clock. */
function setup(options: AppOptions = {}) {
  const clock = { t: 1_000_000 };
  const app = createApp({ ...options, now: () => clock.t });
  const post = (path: string, body: unknown = fitBody, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });
  return { app, clock, post, get };
}

const bearer = (key: string): Record<string, string> => ({ authorization: `Bearer ${key}` });
const errorCode = async (res: Response): Promise<string> => ((await res.json()) as any).error.code;

describe('authentication off (no keys configured)', () => {
  it('leaves every route open, as in local development', async () => {
    const { post, get } = setup();
    expect((await post('/v1/fit')).status).toBe(200);
    expect((await get('/v1/samples')).status).toBe(200);
  });

  it('treats an empty key list like no keys', async () => {
    const { post } = setup({ apiKeys: [] });
    expect((await post('/v1/fit')).status).toBe(200);
  });

  it('ignores a key that is sent anyway', async () => {
    const { post } = setup();
    expect((await post('/v1/fit', fitBody, bearer('whatever'))).status).toBe(200);
  });
});

describe('authentication on', () => {
  it('401 without a key, with a challenge and no key material in the body', async () => {
    const { post } = setup({ apiKeys: KEYS });
    const res = await post('/v1/fit');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    expect(await errorCode(res.clone())).toBe('UNAUTHORIZED');
    const text = await res.text();
    expect(text).not.toContain(KEY_A);
    expect(text).not.toContain(KEY_B);
  });

  it('401 for a wrong key, and does not reveal how close it was', async () => {
    const { post } = setup({ apiKeys: KEYS });
    for (const key of ['nope', KEY_A.slice(0, -1), `${KEY_A}x`, KEY_A.toUpperCase()]) {
      const res = await post('/v1/fit', fitBody, bearer(key));
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain(key);
    }
  });

  it.each([
    ['Authorization: Bearer', bearer(KEY_A)],
    ['X-API-Key', { 'x-api-key': KEY_A }],
  ])('200 with a valid key via %s', async (_label, headers) => {
    const { post } = setup({ apiKeys: KEYS });
    const res = await post('/v1/fit', fitBody, headers);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).fit.recommended).toBe('M');
  });

  it('either configured key works', async () => {
    const { post } = setup({ apiKeys: KEYS });
    expect((await post('/v1/fit', fitBody, bearer(KEY_A))).status).toBe(200);
    expect((await post('/v1/fit', fitBody, bearer(KEY_B))).status).toBe(200);
  });

  it('protects /v1/body/estimate too', async () => {
    const { post } = setup({ apiKeys: KEYS });
    const input = { heightCm: 165, weightKg: 58 };
    expect((await post('/v1/body/estimate', input)).status).toBe(401);
    expect((await post('/v1/body/estimate', input, bearer(KEY_A))).status).toBe(200);
  });

  it('keeps /health and the sample charts open', async () => {
    const { get } = setup({ apiKeys: KEYS });
    expect((await get('/health')).status).toBe(200);
    expect((await get('/v1/samples')).status).toBe(200);
  });

  it('answers CORS preflight without a key (browsers never send credentials on it)', async () => {
    const { app } = setup({ apiKeys: KEYS });
    const res = await app.request('/v1/fit', {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-headers')).toContain('authorization');
  });

  it('checks the key before looking at the body', async () => {
    const { post } = setup({ apiKeys: KEYS });
    expect((await post('/v1/fit', '{not json')).status).toBe(401); // no key: never parsed
    const res = await post('/v1/fit', '{not json', bearer(KEY_A));
    expect(res.status).toBe(400); // with a key it is the usual error
    expect(await errorCode(res)).toBe('INVALID_JSON');
  });

  it('an Authorization header wins: a bad one is not rescued by a good X-API-Key', async () => {
    const { post } = setup({ apiKeys: KEYS });
    const res = await post('/v1/fit', fitBody, { authorization: 'Basic dXNlcjpwYXNz', 'x-api-key': KEY_A });
    expect(res.status).toBe(401);
  });

  it('sends CORS headers on a 401 so a browser can read it', async () => {
    const { post } = setup({ apiKeys: KEYS });
    const res = await post('/v1/fit', fitBody, { origin: 'http://localhost:5173' });
    expect(res.status).toBe(401);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });
});

describe('rate limiting', () => {
  const limited = (extra: AppOptions = {}): AppOptions => ({ rateLimit: { anonymous: 3, authenticated: 5 }, ...extra });

  it('is on by default, with generous limits', async () => {
    const { post } = setup();
    const res = await post('/v1/fit');
    expect(res.headers.get('ratelimit-limit')).toBe('1200');
    expect(res.headers.get('ratelimit-remaining')).toBe('1199');
  });

  it('keeps the defaults for options that are explicitly undefined', async () => {
    const { post } = setup({ rateLimit: { anonymous: undefined, authenticated: undefined } });
    const res = await post('/v1/fit');
    expect(res.status).toBe(200);
    expect(res.headers.get('ratelimit-limit')).toBe('1200');
  });

  it('can be turned off', async () => {
    const { post } = setup({ rateLimit: false });
    const res = await post('/v1/fit');
    expect(res.headers.get('ratelimit-limit')).toBeNull();
    for (let i = 0; i < 50; i++) expect((await post('/v1/fit')).status).toBe(200);
  });

  it('counts down in headers, then 429s with Retry-After', async () => {
    const { post } = setup(limited());
    for (const remaining of ['2', '1', '0']) {
      const res = await post('/v1/fit');
      expect(res.status).toBe(200);
      expect(res.headers.get('ratelimit-limit')).toBe('3');
      expect(res.headers.get('ratelimit-remaining')).toBe(remaining);
      expect(res.headers.get('ratelimit-reset')).toBe('60');
    }
    const blocked = await post('/v1/fit');
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('60');
    expect(blocked.headers.get('ratelimit-remaining')).toBe('0');
    expect(await errorCode(blocked)).toBe('RATE_LIMITED');
  });

  it('lets the client back in when the window ends', async () => {
    const { post, clock } = setup(limited());
    for (let i = 0; i < 4; i++) await post('/v1/fit');
    expect((await post('/v1/fit')).status).toBe(429);
    clock.t += 30_000;
    const half = await post('/v1/fit');
    expect(half.status).toBe(429);
    expect(half.headers.get('retry-after')).toBe('30');
    clock.t += 30_000;
    expect((await post('/v1/fit')).status).toBe(200);
  });

  it('does not limit /health', async () => {
    const { get } = setup(limited());
    for (let i = 0; i < 10; i++) expect((await get('/health')).status).toBe(200);
  });

  it('limits the public sample charts too, by address', async () => {
    const { get } = setup(limited({ apiKeys: KEYS }));
    for (let i = 0; i < 3; i++) expect((await get('/v1/samples')).status).toBe(200);
    expect((await get('/v1/samples')).status).toBe(429);
  });

  it('answers 429 with CORS headers that expose the rate-limit headers', async () => {
    const { post } = setup(limited());
    for (let i = 0; i < 3; i++) await post('/v1/fit');
    const res = await post('/v1/fit', fitBody, { origin: 'http://localhost:5173' });
    expect(res.status).toBe(429);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const exposed = res.headers.get('access-control-expose-headers') ?? '';
    for (const h of ['RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After']) {
      expect(exposed).toContain(h);
    }
  });

  describe('with API keys', () => {
    it('gives a valid key its own, larger allowance', async () => {
      const { post } = setup(limited({ apiKeys: KEYS }));
      for (let i = 0; i < 5; i++) {
        const res = await post('/v1/fit', fitBody, bearer(KEY_A));
        expect(res.status).toBe(200);
        expect(res.headers.get('ratelimit-limit')).toBe('5');
      }
      expect((await post('/v1/fit', fitBody, bearer(KEY_A))).status).toBe(429);
    });

    it('counts each key separately, and separately from anonymous callers', async () => {
      const { post } = setup(limited({ apiKeys: KEYS }));
      for (let i = 0; i < 6; i++) await post('/v1/fit', fitBody, bearer(KEY_A));
      expect((await post('/v1/fit', fitBody, bearer(KEY_A))).status).toBe(429);
      expect((await post('/v1/fit', fitBody, bearer(KEY_B))).status).toBe(200);
      expect((await post('/v1/fit')).status).toBe(401); // anonymous: not rate limited yet, just unauthorised
    });

    it('counts a key the same wherever it comes from', async () => {
      const { post } = setup(limited({ apiKeys: KEYS, trustProxy: true }));
      for (let i = 0; i < 5; i++) {
        await post('/v1/fit', fitBody, { ...bearer(KEY_A), 'x-forwarded-for': `203.0.113.${i}` });
      }
      const res = await post('/v1/fit', fitBody, { ...bearer(KEY_A), 'x-forwarded-for': '198.51.100.9' });
      expect(res.status).toBe(429);
    });

    it('throttles key guessing: wrong keys count against the caller address', async () => {
      const { post } = setup(limited({ apiKeys: KEYS }));
      expect((await post('/v1/fit', fitBody, bearer('guess-1'))).status).toBe(401);
      expect((await post('/v1/fit', fitBody, bearer('guess-2'))).status).toBe(401);
      expect((await post('/v1/fit', fitBody, bearer('guess-3'))).status).toBe(401);
      expect((await post('/v1/fit', fitBody, bearer('guess-4'))).status).toBe(429);
    });

    it('does not let a flood of wrong keys lock out a legitimate key', async () => {
      const { post } = setup(limited({ apiKeys: KEYS }));
      for (let i = 0; i < 10; i++) await post('/v1/fit', fitBody, bearer(`guess-${i}`));
      expect((await post('/v1/fit', fitBody, bearer(KEY_A))).status).toBe(200);
    });

    it('sends rate-limit headers on a 401 as well', async () => {
      const { post } = setup(limited({ apiKeys: KEYS }));
      const res = await post('/v1/fit');
      expect(res.status).toBe(401);
      expect(res.headers.get('ratelimit-limit')).toBe('3');
      expect(res.headers.get('ratelimit-remaining')).toBe('2');
    });
  });

  describe('which address is used', () => {
    const from = (xff: string) => ({ 'x-forwarded-for': xff });

    it('ignores X-Forwarded-For by default: a client cannot pick its own bucket', async () => {
      const { post } = setup({ rateLimit: { anonymous: 2 } });
      expect((await post('/v1/fit', fitBody, from('203.0.113.1'))).status).toBe(200);
      expect((await post('/v1/fit', fitBody, from('203.0.113.2'))).status).toBe(200);
      expect((await post('/v1/fit', fitBody, from('203.0.113.3'))).status).toBe(429);
    });

    it('behind a trusted proxy, separates clients by the address the proxy appended', async () => {
      const { post } = setup({ rateLimit: { anonymous: 2 }, trustProxy: true });
      for (let i = 0; i < 2; i++) expect((await post('/v1/fit', fitBody, from('203.0.113.1'))).status).toBe(200);
      expect((await post('/v1/fit', fitBody, from('203.0.113.1'))).status).toBe(429);
      expect((await post('/v1/fit', fitBody, from('203.0.113.2'))).status).toBe(200);
    });

    it('behind a trusted proxy, ignores addresses the client put earlier in the header', async () => {
      const { post } = setup({ rateLimit: { anonymous: 2 }, trustProxy: true });
      // the client claims a different leftmost address every time; the proxy always appends the real one
      for (let i = 0; i < 2; i++) {
        expect((await post('/v1/fit', fitBody, from(`10.0.0.${i}, 203.0.113.7`))).status).toBe(200);
      }
      expect((await post('/v1/fit', fitBody, from('10.0.0.99, 203.0.113.7'))).status).toBe(429);
    });

    it('falls back to a shared bucket when there is no address at all', async () => {
      const { post } = setup({ rateLimit: { anonymous: 2 }, trustProxy: true });
      await post('/v1/fit');
      await post('/v1/fit');
      expect((await post('/v1/fit')).status).toBe(429);
    });
  });
});
