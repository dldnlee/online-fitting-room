import { describe, expect, it } from 'vitest';
import {
  H,
  NEUTRAL,
  VERDICT_COLOR,
  ZONE_BANDS,
  buildLoft,
  ellipsePerimeter,
  ellipseSemiAxes,
  girthAt,
  legOffsetX,
  legSections,
  makeInterpolator,
  ringPerimeterAt,
  torsoSections,
  zoneColorAt,
  type BodyParams,
} from './bodyGeometry';

const base: BodyParams = { heightCm: 165, chest: 90, waist: 74, hip: 96, thigh: 56 };

describe('ellipse helpers', () => {
  it.each([
    [90, 1.4],
    [74, 1.3],
    [56, 1.0],
    [120, 2.4],
  ])('semi-axes reproduce girth %s at aspect %s', (girth, aspect) => {
    const { a, b } = ellipseSemiAxes(girth, aspect);
    expect(a / b).toBeCloseTo(aspect, 9);
    expect(ellipsePerimeter(a, b)).toBeCloseTo(girth, 6);
  });
});

describe('PCHIP interpolator', () => {
  const f = makeInterpolator([0, 1, 3, 4], [10, 20, 20, 5]);

  it('passes exactly through its key points', () => {
    expect(f(0)).toBe(10);
    expect(f(1)).toBe(20);
    expect(f(3)).toBe(20);
    expect(f(4)).toBe(5);
  });

  it('never overshoots the key values (no bulges between sections)', () => {
    for (let x = 0; x <= 4; x += 0.05) {
      expect(f(x)).toBeLessThanOrEqual(20 + 1e-9);
      expect(f(x)).toBeGreaterThanOrEqual(5 - 1e-9);
    }
  });

  it('clamps outside the range', () => {
    expect(f(-5)).toBe(10);
    expect(f(99)).toBe(5);
  });

  it('handles one and two points', () => {
    expect(makeInterpolator([2], [7])(100)).toBe(7);
    expect(makeInterpolator([0, 10], [0, 100])(5)).toBeCloseTo(50, 9);
  });
});

describe('slider -> centimetre calibration', () => {
  // Rings sit exactly at key heights; the only error is polygon-vs-ellipse (48-gon: ~0.07%).
  const tol = (v: number): number => v * 0.003;

  const torso = (p: BodyParams) => buildLoft(torsoSections(p));
  const leg = (p: BodyParams) => buildLoft(legSections(p));

  it.each([
    [base],
    [{ heightCm: 150, chest: 78, waist: 60, hip: 84, thigh: 48 }],
    [{ heightCm: 185, chest: 112, waist: 98, hip: 108, thigh: 64 }],
    [{ heightCm: 165, chest: 130, waist: 120, hip: 140, thigh: 78 }],
  ])('torso and leg circumferences equal the slider values: %j', (p) => {
    const t = torso(p);
    expect(Math.abs(ringPerimeterAt(t, p.heightCm * H.chest) - p.chest)).toBeLessThan(tol(p.chest));
    expect(Math.abs(ringPerimeterAt(t, p.heightCm * H.waist) - p.waist)).toBeLessThan(tol(p.waist));
    expect(Math.abs(ringPerimeterAt(t, p.heightCm * H.hip) - p.hip)).toBeLessThan(tol(p.hip));
    expect(Math.abs(ringPerimeterAt(leg(p), p.heightCm * H.thigh) - p.thigh)).toBeLessThan(tol(p.thigh));
  });

  it('girthAt returns the key value exactly at every key height', () => {
    for (const s of torsoSections(base)) expect(girthAt(torsoSections(base), s.y)).toBeCloseTo(s.girth, 9);
  });

  it('sliders are independent: changing the waist does not move the chest or hip rings', () => {
    const a = torso(base);
    const b = torso({ ...base, waist: 90 });
    expect(ringPerimeterAt(b, base.heightCm * H.chest)).toBeCloseTo(ringPerimeterAt(a, base.heightCm * H.chest), 6);
    expect(ringPerimeterAt(b, base.heightCm * H.hip)).toBeCloseTo(ringPerimeterAt(a, base.heightCm * H.hip), 6);
    expect(ringPerimeterAt(b, base.heightCm * H.waist)).toBeGreaterThan(ringPerimeterAt(a, base.heightCm * H.waist) + 10);
  });

  it('scales vertically with height', () => {
    const chestY = (h: number): number => torsoSections({ ...base, heightCm: h }).find((s) => s.girth === base.chest)!.y;
    expect(chestY(165)).toBeCloseTo(165 * H.chest, 9);
    expect(chestY(200)).toBeCloseTo(200 * H.chest, 9);
  });
});

describe('mesh validity', () => {
  it.each([[base], [{ heightCm: 100, chest: 60, waist: 48, hip: 70, thigh: 38 }], [{ heightCm: 230, chest: 160, waist: 150, hip: 160, thigh: 95 }]])(
    'finite vertices and in-range indices: %j',
    (p) => {
      for (const sections of [torsoSections(p), legSections(p)]) {
        const mesh = buildLoft(sections);
        expect(mesh.positions.every(Number.isFinite)).toBe(true);
        const max = mesh.positions.length / 3;
        expect(Math.max(...mesh.indices)).toBeLessThan(max);
        expect(mesh.indices.length % 3).toBe(0);
      }
    },
  );

  it('legs never overlap at any thigh size', () => {
    for (let thigh = 38; thigh <= 95; thigh += 1) {
      const p = { ...base, thigh };
      expect(legOffsetX(p)).toBeGreaterThanOrEqual(thigh / (2 * Math.PI));
    }
  });
});

describe('zone colouring', () => {
  const bands = ZONE_BANDS.torso;
  const y = (f: number): number => f * base.heightCm;

  it('is neutral when no verdicts are given', () => {
    expect(zoneColorAt(y(H.chest), base.heightCm, bands, {})).toEqual(NEUTRAL);
  });

  it('is the verdict colour at the zone centre', () => {
    const c = zoneColorAt(y(H.chest), base.heightCm, bands, { chest: 'tight' });
    c.forEach((v, i) => expect(v).toBeCloseTo(VERDICT_COLOR.tight[i]!, 1));
  });

  it('fades back to neutral far from any coloured zone', () => {
    const c = zoneColorAt(y(0.95), base.heightCm, bands, { chest: 'tight', waist: 'fit', hip: 'loose' });
    expect(c).toEqual(NEUTRAL);
  });

  it('ignores zones without a verdict (e.g. thigh on a top)', () => {
    expect(zoneColorAt(y(0.42), base.heightCm, ZONE_BANDS.leg, { chest: 'tight' })).toEqual(NEUTRAL);
  });

  it('keeps each zone its own colour when several are set', () => {
    const verdicts = { chest: 'tight', waist: 'fit', hip: 'loose' } as const;
    const near = (a: number[], b: number[]): boolean => a.every((v, i) => Math.abs(v - b[i]!) < 0.15);
    expect(near(zoneColorAt(y(H.chest), base.heightCm, bands, verdicts), VERDICT_COLOR.tight)).toBe(true);
    expect(near(zoneColorAt(y(H.waist), base.heightCm, bands, verdicts), VERDICT_COLOR.fit)).toBe(true);
    expect(near(zoneColorAt(y(H.hip), base.heightCm, bands, verdicts), VERDICT_COLOR.loose)).toBe(true);
  });
});
