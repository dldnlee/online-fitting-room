import { describe, expect, it } from 'vitest';
import { createAuthenticator, extractApiKey, parseApiKeys } from './auth';

const KEY_A = 'key-alpha-0123456789abcdef01';
const KEY_B = 'key-bravo-0123456789abcdef01';

describe('parseApiKeys', () => {
  it.each([[undefined], [''], ['   '], [' , ,']])('%j means no keys (authentication off)', (spec) => {
    expect(parseApiKeys(spec)).toEqual([]);
  });

  it('parses name=key entries, tolerating spaces and a trailing comma', () => {
    expect(parseApiKeys(` acme = ${KEY_A} , demo-site=${KEY_B},`)).toEqual([
      { name: 'acme', key: KEY_A },
      { name: 'demo-site', key: KEY_B },
    ]);
  });

  const bad: Array<[string, string, RegExp]> = [
    ['no equals sign', KEY_A, /expected name=key/],
    ['empty name', `=${KEY_A}`, /name must be/],
    ['name with a space', `my app=${KEY_A}`, /name must be/],
    ['name with punctuation', `a.b=${KEY_A}`, /name must be/],
    ['name too long', `${'n'.repeat(33)}=${KEY_A}`, /name must be/],
    ['key too short', 'acme=short-key-123', /key must be 24-128/],
    ['key with a forbidden character', `acme=${KEY_A}!`, /key must be 24-128/],
    ['key too long', `acme=${'k'.repeat(129)}`, /key must be 24-128/],
    ['duplicate name', `acme=${KEY_A},acme=${KEY_B}`, /duplicate name "acme"/],
    ['the same key under two names', `a=${KEY_A},b=${KEY_A}`, /already used/],
  ];
  it.each(bad)('rejects %s', (_label, spec, message) => {
    expect(() => parseApiKeys(spec)).toThrowError(message);
  });

  it('never puts a key in an error message', () => {
    for (const spec of ['acme=short-key-123', `acme=${KEY_A}!`, `a=${KEY_A},a=${KEY_B}`, `a=${KEY_A},b=${KEY_A}`]) {
      try {
        parseApiKeys(spec);
      } catch (e) {
        const message = (e as Error).message;
        expect(message).not.toContain('short-key-123');
        expect(message).not.toContain(KEY_A);
        expect(message).not.toContain(KEY_B);
      }
    }
  });
});

describe('createAuthenticator', () => {
  const authenticate = createAuthenticator([
    { name: 'acme', key: KEY_A },
    { name: 'demo', key: KEY_B },
  ]);

  it('returns the owner of a matching key', () => {
    expect(authenticate(KEY_A)).toBe('acme');
    expect(authenticate(KEY_B)).toBe('demo');
  });

  it.each([
    ['nothing', undefined],
    ['an empty string', ''],
    ['a wrong key', 'key-charlie-0123456789abcdef01'],
    ['a prefix of a key', KEY_A.slice(0, -1)],
    ['a key with extra characters', `${KEY_A}x`],
    ['a key in a different case', KEY_A.toUpperCase()],
  ])('rejects %s', (_label, presented) => {
    expect(authenticate(presented)).toBeNull();
  });

  it('accepts nothing when no keys are configured', () => {
    expect(createAuthenticator([])(KEY_A)).toBeNull();
  });
});

describe('extractApiKey', () => {
  const headers = (init: Record<string, string>): Headers => new Headers(init);

  it('reads a Bearer token (scheme case-insensitive)', () => {
    expect(extractApiKey(headers({ authorization: `Bearer ${KEY_A}` }))).toBe(KEY_A);
    expect(extractApiKey(headers({ authorization: `bearer   ${KEY_A}  ` }))).toBe(KEY_A);
  });

  it('reads X-API-Key', () => {
    expect(extractApiKey(headers({ 'x-api-key': ` ${KEY_A} ` }))).toBe(KEY_A);
  });

  it('is undefined when no key is presented', () => {
    expect(extractApiKey(headers({}))).toBeUndefined();
    expect(extractApiKey(headers({ 'x-api-key': '   ' }))).toBeUndefined();
  });

  it('an Authorization header wins, and a malformed one is an invalid key, not a fallback to X-API-Key', () => {
    expect(extractApiKey(headers({ authorization: 'Basic dXNlcjpwYXNz', 'x-api-key': KEY_A }))).toBe('');
    expect(extractApiKey(headers({ authorization: 'Bearer', 'x-api-key': KEY_A }))).toBe('');
    expect(extractApiKey(headers({ authorization: 'Bearer a b' }))).toBe('');
    expect(extractApiKey(headers({ authorization: `Bearer ${KEY_B}`, 'x-api-key': KEY_A }))).toBe(KEY_B);
  });
});
