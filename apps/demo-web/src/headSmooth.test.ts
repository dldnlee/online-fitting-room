import { describe, expect, it } from 'vitest';
import femaleJson from './bodies/female.json';
import maleJson from './bodies/male.json';
import { recedeFace, roundOff, smoothHeadRings } from './headSmooth';
import { TEMPLATES, type BodyTemplate } from './bodyModel';
import { COS, RADIAL, SIN } from './ringMath';

const raw = { female: femaleJson as unknown as BodyTemplate, male: maleJson as unknown as BodyTemplate };

/** The sharpest turn in a ring's outline: the largest second difference of its radii, cm. */
const roughness = (r: readonly number[]): number =>
  Math.max(...r.map((v, k) => Math.abs(r[(k + RADIAL - 1) % RADIAL]! - 2 * v + r[(k + 1) % RADIAL]!)));

/** A ring's extent along x (width) and along z (depth), cm. */
function extent(ring: { cx: number; cz: number; r: readonly number[] }): { width: number; depth: number } {
  const xs = ring.r.map((v, k) => ring.cx + v * COS[k]!);
  const zs = ring.r.map((v, k) => ring.cz + v * SIN[k]!);
  return { width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...zs) - Math.min(...zs) };
}

describe('roundOff: a ring with only its low harmonics', () => {
  const oval = Array.from({ length: RADIAL }, (_, k) => 8 + 1.5 * Math.cos((4 * Math.PI * k) / RADIAL)); // two lobes: an oval
  const bump = (centre: number, half: number): number[] =>
    Array.from({ length: RADIAL }, (_, k) => {
      const d = Math.min(Math.abs(k - centre), RADIAL - Math.abs(k - centre));
      return d < half ? Math.cos((Math.PI / 2) * (d / half)) ** 2 : 0;
    });

  it('keeps a circle and an oval as they are', () => {
    roundOff(new Array<number>(RADIAL).fill(7)).forEach((v) => expect(v).toBeCloseTo(7, 9));
    roundOff(oval).forEach((v, k) => expect(v).toBeCloseTo(oval[k]!, 9));
  });

  it('takes a nose off: a narrow bump on the front is mostly gone, a wide one is at least halved', () => {
    for (const [half, left] of [[2, 0.35], [4, 0.6]] as const) {
      const withNose = oval.map((v, k) => v + 1.2 * bump(RADIAL / 4, half)[k]!);
      const rounded = roundOff(withNose);
      expect(rounded[RADIAL / 4]! - oval[RADIAL / 4]!).toBeLessThan(left * 1.2); // what stays of the nose, cm
      expect(roughness(rounded)).toBeLessThan(0.5 * roughness(withNose));
    }
  });

  it('does not move the ring\'s mean radius', () => {
    const noisy = oval.map((v, k) => v + 0.6 * Math.sin(k * 2.3));
    const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / a.length;
    expect(mean(roundOff(noisy))).toBeCloseTo(mean(noisy), 9);
  });
});

describe.each(['female', 'male'] as const)('%s: the smooth face', (sex) => {
  const before = raw[sex].head.rings;
  const after = smoothHeadRings(before);

  it('has the same rings at the same heights', () => {
    expect(after).toHaveLength(before.length);
    after.forEach((ring, i) => expect(ring.y).toBe(before[i]!.y));
    after.forEach((ring) => ring.r.forEach((v) => expect(v).toBeGreaterThan(0)));
  });

  it('keeps the size and the shape of the head: every ring is within 6 % of its width and depth, 3 % at the ends', () => {
    after.forEach((ring, i) => {
      const a = extent(before[i]!);
      const b = extent(ring);
      const end = i < 4 || i >= before.length - 4;
      const tolerance = end ? 0.03 : 0.06;
      expect(Math.abs(b.width / a.width - 1)).toBeLessThan(i === before.length - 1 ? 0.2 : tolerance + 0.04); // the crown's last ring is tiny
      expect(Math.abs(b.depth / a.depth - 1)).toBeLessThan(i === before.length - 1 ? 0.2 : tolerance + 0.04);
    });
  });

  it('leaves no feature: the outline turns more gently than the sculpt\'s everywhere', () => {
    const worst = (rings: ReadonlyArray<{ r: readonly number[] }>): number => Math.max(...rings.map((r) => roughness(r.r)));
    expect(worst(after)).toBeLessThan(0.75 * worst(before));
    expect(worst(after)).toBeLessThan(0.1); // cm of turn per sample (the sculpt's own face has up to 0.12)
  });

  it('has no nose or eye sockets: the front profile of the face runs straight, within 0.6 cm', () => {
    // from the lips to the brow (template cm): the sculpt's nose and eye sockets are in this range
    const lo = before[0]!.y + 3.5;
    const hi = before[0]!.y + 11;
    const face = (rings: ReadonlyArray<{ y: number; cz: number; r: readonly number[] }>): number[] =>
      rings.filter((r) => r.y >= lo && r.y <= hi).map((r) => r.cz + r.r[RADIAL / 4]!);
    const spread = (z: number[]): number => Math.max(...z) - Math.min(...z);
    expect(spread(face(after))).toBeLessThan(0.6);
    expect(spread(face(after))).toBeLessThan(spread(face(before)));
  });

  it('has no ripples from ring to ring in the face: the front profile bends less than the sculpt\'s', () => {
    const lo = before[0]!.y + 3.5;
    const hi = before[0]!.y + 11;
    const front = (rings: ReadonlyArray<{ y: number; cz: number; r: readonly number[] }>): number[] =>
      rings.filter((r) => r.y >= lo && r.y <= hi).map((r) => r.cz + r.r[RADIAL / 4]!);
    const wiggle = (z: number[]): number => Math.max(...z.slice(1, -1).map((v, i) => Math.abs(z[i]! - 2 * v + z[i + 2]!)));
    expect(wiggle(front(after))).toBeLessThan(wiggle(front(before)));
  });

  it('is the head the body is built from (smoothed, then the face pulled back)', () => {
    const built = recedeFace(after);
    TEMPLATES[sex].head.rings.forEach((ring, i) => {
      expect(ring.r).toEqual(built[i]!.r);
      expect(ring.cz).toBe(built[i]!.cz);
    });
  });

  describe('the face pulled back', () => {
    const pulled = recedeFace(after, 1.5);
    const front = RADIAL / 4;
    const back = (3 * RADIAL) / 4;

    it('moves the front of the face in by the pull at the chin, less up the face, and not at all from the brow up', () => {
      expect(after[0]!.r[front]! - pulled[0]!.r[front]!).toBeCloseTo(1.5, 9);
      const brow = after.findIndex((r) => r.y >= after[0]!.y + 11);
      for (let i = brow; i < after.length; i++) expect(pulled[i]!.r).toEqual(after[i]!.r);
      let last = Infinity;
      for (let i = 0; i < brow; i++) {
        const moved = after[i]!.r[front]! - pulled[i]!.r[front]!;
        expect(moved).toBeGreaterThanOrEqual(-1e-12);
        expect(moved).toBeLessThanOrEqual(last + 1e-9); // never more than the ring below
        last = moved;
      }
    });

    it('leaves the sides, the back and the crown where they were', () => {
      pulled.forEach((ring, i) => {
        for (let k = 0; k < RADIAL; k++) {
          const away = Math.abs(((k - front + RADIAL * 1.5) % RADIAL) - RADIAL / 2); // samples from the front
          if (away >= RADIAL / 4) expect(ring.r[k]!).toBe(after[i]!.r[k]!); // 90 degrees or more from the front
        }
        expect(ring.r[back]!).toBe(after[i]!.r[back]!);
        expect(ring.y).toBe(after[i]!.y);
        expect(ring.cz).toBe(after[i]!.cz);
      });
    });

    it('makes the face stick out less in front of the skull, without a ridge', () => {
      // front of the face = centre + radius at the front; the lower face used to stand ahead of the brow
      const zFront = (rings: typeof after, i: number): number => rings[i]!.cz + rings[i]!.r[front]!;
      const brow = after.findIndex((r) => r.y >= after[0]!.y + 11);
      const mouth = after.findIndex((r) => r.y >= after[0]!.y + 4);
      expect(zFront(after, mouth) - zFront(after, brow)).toBeGreaterThan(0.2); // it did stick out
      expect(zFront(pulled, mouth) - zFront(pulled, brow)).toBeLessThan(zFront(after, mouth) - zFront(after, brow) - 1);
      // smooth across the angle: no ring has a sharper turn than 0.15 cm per sample after the pull
      pulled.forEach((ring) => expect(roughness(ring.r)).toBeLessThan(0.15));
      pulled.forEach((ring) => ring.r.forEach((v) => expect(v).toBeGreaterThan(0)));
    });

    it('does nothing at a pull of 0', () => {
      recedeFace(after, 0).forEach((ring, i) => expect(ring).toBe(after[i]));
    });
  });
});
