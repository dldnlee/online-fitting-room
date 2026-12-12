import { describe, expect, it } from 'vitest';
import { RateLimiter } from './rateLimit';

const WINDOW = 60_000;

function setup(maxClients = 100) {
  const clock = { t: 1_000_000 };
  const limiter = new RateLimiter(WINDOW, maxClients, () => clock.t);
  return { clock, limiter };
}

describe('RateLimiter', () => {
  it('allows up to the limit, counting down what is left', () => {
    const { limiter } = setup();
    expect(limiter.hit('a', 3)).toMatchObject({ allowed: true, limit: 3, remaining: 2 });
    expect(limiter.hit('a', 3)).toMatchObject({ allowed: true, remaining: 1 });
    expect(limiter.hit('a', 3)).toMatchObject({ allowed: true, remaining: 0 });
  });

  it('blocks beyond the limit and keeps blocking for the rest of the window', () => {
    const { limiter } = setup();
    for (let i = 0; i < 3; i++) limiter.hit('a', 3);
    for (let i = 0; i < 5; i++) expect(limiter.hit('a', 3)).toMatchObject({ allowed: false, remaining: 0 });
  });

  it('starts a fresh window once the old one has run out', () => {
    const { clock, limiter } = setup();
    for (let i = 0; i < 4; i++) limiter.hit('a', 3);
    expect(limiter.hit('a', 3).allowed).toBe(false);
    clock.t += WINDOW - 1;
    expect(limiter.hit('a', 3).allowed).toBe(false); // one ms left
    clock.t += 1;
    expect(limiter.hit('a', 3)).toMatchObject({ allowed: true, remaining: 2 });
  });

  it('reports whole seconds until reset, at least 1', () => {
    const { clock, limiter } = setup();
    expect(limiter.hit('a', 3).resetSeconds).toBe(60);
    clock.t += 1_500;
    expect(limiter.hit('a', 3).resetSeconds).toBe(59); // 58.5 s left, rounded up
    clock.t += WINDOW - 1_500 - 1;
    expect(limiter.hit('a', 3).resetSeconds).toBe(1); // 1 ms left
  });

  it('keeps clients apart', () => {
    const { limiter } = setup();
    for (let i = 0; i < 3; i++) limiter.hit('a', 2);
    expect(limiter.hit('a', 2).allowed).toBe(false);
    expect(limiter.hit('b', 2)).toMatchObject({ allowed: true, remaining: 1 });
  });

  it('a limit of 1 allows exactly one request per window', () => {
    const { limiter } = setup();
    expect(limiter.hit('a', 1).allowed).toBe(true);
    expect(limiter.hit('a', 1).allowed).toBe(false);
  });

  describe('memory', () => {
    it('never tracks more than maxClients, dropping the oldest', () => {
      const { limiter } = setup(3);
      for (const id of ['a', 'b', 'c', 'd', 'e']) limiter.hit(id, 10);
      expect(limiter.size).toBe(3);
      // 'a' was dropped, so it starts over with a full allowance; 'e' is still being counted
      expect(limiter.hit('a', 10).remaining).toBe(9);
      expect(limiter.hit('e', 10).remaining).toBe(8);
    });

    it('sweeps expired clients once a window has passed', () => {
      const { clock, limiter } = setup();
      for (const id of ['a', 'b', 'c']) limiter.hit(id, 10);
      expect(limiter.size).toBe(3);
      clock.t += WINDOW;
      limiter.hit('d', 10); // triggers the sweep
      expect(limiter.size).toBe(1);
    });

    it('does not sweep clients that are still inside their window', () => {
      const { clock, limiter } = setup();
      limiter.hit('a', 10);
      clock.t += WINDOW / 2;
      limiter.hit('b', 10);
      clock.t += WINDOW / 2; // a is expired, b is not
      limiter.hit('c', 10);
      expect(limiter.size).toBe(2);
      expect(limiter.hit('b', 10).remaining).toBe(8);
    });

    it('an active client keeps its count while others come and go below the cap', () => {
      const { limiter } = setup(5);
      for (let i = 0; i < 3; i++) limiter.hit('busy', 3);
      for (const id of ['x', 'y', 'z']) limiter.hit(id, 3);
      expect(limiter.hit('busy', 3).allowed).toBe(false);
    });
  });
});
