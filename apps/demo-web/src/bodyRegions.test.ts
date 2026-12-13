import { describe, expect, it } from 'vitest';
import { bustFieldAt, bustShareOf, regionFields, regionKernels, regionSetupFor, shapeValue } from './bodyRegions';
import { templateFor } from './bodyModel';
import { RADIAL } from './ringMath';

const params = (sex: 'female' | 'male') => ({ sex, heightCm: 165, chest: 86, waist: 71, hip: 93, thigh: 54 });

describe('the bust field', () => {
  for (const sex of ['female', 'male'] as const) {
    const t = templateFor(params(sex));
    const f = regionFields(t);
    const apex = f.ys.findIndex((y) => y === f.bustApexY);

    it(`${sex}: the sculpt's own breasts at 1, and flat + bust is the template's ring again`, () => {
      t.torso.rings.forEach((ring, i) => {
        expect(bustFieldAt(f, i, 1)).toEqual(f.bust[i]);
        for (let k = 0; k < RADIAL; k++) expect(f.flat[i]![k]! + f.bust[i]![k]!).toBeCloseTo(ring.r[k]!, 9);
      });
    });

    it(`${sex}: the fullest ring keeps the measured field at every size and drop, and no field is ever negative`, () => {
      for (const amount of [0.3, 1, 1.8, 3.2]) {
        for (const drop of [-1, 0, 1]) {
          expect(bustFieldAt(f, apex, amount, drop)).toEqual(f.bust[apex]);
          f.ys.forEach((_, i) => expect(Math.min(...bustFieldAt(f, i, amount, drop))).toBeGreaterThanOrEqual(0));
        }
      }
    });

    it(`${sex}: the breasts have no shelf at any size: the field never changes by more than 2.5 cm per cm of height`, () => {
      for (const amount of [0.3, 1, 1.8, 3.2]) {
        for (const drop of [-1, 0, 1]) {
          for (let i = 0; i + 1 < f.ys.length; i++) {
            const a = bustFieldAt(f, i, amount, drop);
            const b = bustFieldAt(f, i + 1, amount, drop);
            const dy = f.ys[i + 1]! - f.ys[i]!;
            for (let k = 0; k < RADIAL; k++) expect(Math.abs((b[k]! - a[k]!) * amount) / dy).toBeLessThan(2.5);
          }
        }
      }
    });

    it(`${sex}: a bigger bust reaches further down and further up, and none of it leaves the chest`, () => {
      const extent = (amount: number): { low: number; top: number } => {
        const live = f.ys.filter((_, i) => bustFieldAt(f, i, amount).some((v) => v > 1e-9));
        return { low: Math.min(...live), top: Math.max(...live) };
      };
      expect(extent(3).low).toBeLessThan(extent(1).low);
      expect(extent(3).top).toBeGreaterThan(extent(1).top);
      expect(extent(3).low).toBeGreaterThanOrEqual(f.bustFloorY);
      expect(extent(3).top).toBeLessThan(t.landmarks.shoulder + 0.5);
    });
  }
});

describe('the shape controls', () => {
  it('clamp to -1..1 and read a missing control as 0', () => {
    expect(shapeValue(undefined)).toBe(0);
    expect(shapeValue(7)).toBe(1);
    expect(shapeValue(-7)).toBe(-1);
    expect(shapeValue(0.25)).toBe(0.25);
  });

  it('bust fullness moves the bust\'s share of a chest change between a broad frame and all bust', () => {
    const setup = regionSetupFor('female');
    expect(bustShareOf(setup, 0)).toBe(setup.share.bust);
    expect(bustShareOf(setup, undefined)).toBe(setup.share.bust);
    expect(bustShareOf(setup, 1)).toBe(1);
    expect(bustShareOf(setup, -1)).toBeCloseTo(0.3, 12);
    expect(bustShareOf(setup, -0.5)).toBeLessThan(bustShareOf(setup, 0));
    expect(bustShareOf(setup, 0.5)).toBeGreaterThan(bustShareOf(setup, 0));
  });

  it('the belly and the hip kernels stay inside their heights whatever the controls say', () => {
    const t = templateFor(params('female'));
    const ys = regionFields(t).ys;
    const lm = t.landmarks;
    for (const bellyHeight of [-1, 0, 1]) {
      for (const seat of [-1, 0, 1]) {
        const { belly, hip } = regionKernels(t, ys, { bellyHeight, seat });
        ys.forEach((y, i) => {
          if (Math.abs(y - lm.chest) < 1e-6 || Math.abs(y - lm.hip) < 1e-6 || y >= lm.underbust) {
            expect(Math.max(...belly[i]!)).toBe(0); // the belly never reaches the chest or the hip's own ring
          }
          if (Math.abs(y - lm.waist) < 1e-6 || y >= lm.waist + 4) expect(Math.max(...hip[i]!)).toBe(0); // the hips never reach the waist's ring
          expect(Math.min(...belly[i]!, ...hip[i]!)).toBeGreaterThanOrEqual(0);
        });
      }
    }
  });
});
