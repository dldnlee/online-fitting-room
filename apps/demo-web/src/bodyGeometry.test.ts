import { describe, expect, it } from 'vitest';
import {
  H,
  NEUTRAL,
  VERDICT_COLOR,
  ZONE_BANDS,
  armLength,
  armSections,
  buildLoft,
  ellipsePerimeter,
  ellipseSemiAxes,
  figureTop,
  girthAt,
  layoutY,
  legOffsetX,
  legSections,
  makeInterpolator,
  neckSections,
  ringPerimeterAt,
  shoulderHalfWidth,
  sleeveBand,
  torsoSections,
  zoneBandsFor,
  zoneColorAt,
  type BodyParams,
  type LoftMesh,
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

describe('shoulder and sleeve sliders', () => {
  /** Full x-extent of the ring at height y. */
  const widthAt = (mesh: LoftMesh, y: number): number => {
    let lo = Infinity;
    let hi = -Infinity;
    mesh.ys.forEach((vy, i) => {
      if (Math.abs(vy - y) < 1e-4) {
        const x = mesh.positions[i * 3]!;
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
    });
    return hi - lo;
  };

  it.each([[32], [39], [46], [58]])('the shoulder ring is exactly the slider width: %s cm', (shoulder) => {
    const p = { ...base, shoulder };
    expect(widthAt(buildLoft(torsoSections(p)), p.heightCm * H.shoulder)).toBeCloseTo(shoulder, 3);
    expect(shoulderHalfWidth(p)).toBeCloseTo(shoulder / 2, 9);
  });

  it('the shoulder slider does not move the chest, waist or hip rings', () => {
    const a = buildLoft(torsoSections(base));
    const b = buildLoft(torsoSections({ ...base, shoulder: 52 }));
    for (const f of [H.chest, H.waist, H.hip]) {
      expect(ringPerimeterAt(b, base.heightCm * f)).toBeCloseTo(ringPerimeterAt(a, base.heightCm * f), 6);
    }
  });

  it('without a shoulder width the shoulders follow the chest, as before', () => {
    const girth = torsoSections(base).find((s) => s.aspect === 2.4)!.girth;
    expect(girth).toBeCloseTo(base.chest * 1.02 + 4, 9);
  });

  it.each([[45], [53], [62]])('the arm ends exactly at the slider length: %s cm', (sleeve) => {
    const p = { ...base, sleeve };
    expect(armLength(p)).toBe(sleeve);
    expect(Math.min(...armSections(p).map((s) => s.y))).toBeCloseTo(-sleeve, 9);
  });

  it('without a sleeve length the arm is 0.335 x height, as before', () => {
    expect(armLength(base)).toBeCloseTo(0.335 * base.heightCm, 9);
    expect(Math.min(...armSections(base).map((s) => s.y))).toBeCloseTo(-0.335 * base.heightCm, 9);
  });

  it('a longer arm keeps its girths and key order', () => {
    const short = armSections({ ...base, sleeve: 45 });
    const long = armSections({ ...base, sleeve: 62 });
    expect(long.map((s) => s.girth)).toEqual(short.map((s) => s.girth));
    for (let i = 1; i < long.length; i++) expect(long[i]!.y).toBeGreaterThan(long[i - 1]!.y);
  });

  it('arm meshes are valid at extreme lengths', () => {
    for (const sleeve of [40, 80]) {
      const mesh = buildLoft(armSections({ ...base, sleeve }));
      expect(mesh.positions.every(Number.isFinite)).toBe(true);
      expect(Math.max(...mesh.indices)).toBeLessThan(mesh.positions.length / 3);
    }
  });

  it('the shoulder ring takes the shoulder verdict colour', () => {
    const c = zoneColorAt(base.heightCm * H.shoulder, base.heightCm, ZONE_BANDS.torso, { shoulder: 'loose' });
    c.forEach((v, i) => expect(v).toBeCloseTo(VERDICT_COLOR.loose[i]!, 5));
  });

  it('the arm takes the sleeve verdict colour along its length, and stays neutral without one', () => {
    const p = { ...base, sleeve: 56 };
    const band = sleeveBand(p);
    const mid = zoneColorAt(-armLength(p) / 2, p.heightCm, [band], { sleeve: 'tight' });
    mid.forEach((v, i) => expect(v).toBeCloseTo(VERDICT_COLOR.tight[i]!, 5));
    const wrist = zoneColorAt(-armLength(p), p.heightCm, [band], { sleeve: 'tight' });
    expect(wrist).not.toEqual(NEUTRAL);
    expect(zoneColorAt(-armLength(p) / 2, p.heightCm, [band], {})).toEqual(NEUTRAL);
  });
});

describe('leg length and back length sliders', () => {
  const tall = (legLength: number, backLength: number): BodyParams => ({ ...base, legLength, backLength });
  const topOf = (mesh: LoftMesh): number => Math.max(...mesh.ys);

  it('change nothing when neither is given', () => {
    for (const f of [0, 0.045, H.ankle, 0.3, H.waist, H.chest, H.neckBase, 0.935]) {
      expect(layoutY(base, f)).toBe(f * base.heightCm);
    }
  });

  it('put the waist exactly legLength above the ankle and the neck exactly backLength above the waist', () => {
    const p = tall(100, 42);
    const ankle = layoutY(p, H.ankle);
    const waist = layoutY(p, H.waist);
    expect(ankle).toBeCloseTo(H.ankle * base.heightCm, 9); // feet do not move
    expect(waist - ankle).toBeCloseTo(100, 9);
    expect(layoutY(p, H.neckBase) - waist).toBeCloseTo(42, 9);
  });

  it('keep the head and neck as a rigid piece, only shifted', () => {
    const a = tall(92, 38);
    const b = tall(104, 44);
    const shift = layoutY(b, H.neckBase) - layoutY(a, H.neckBase);
    for (const f of [H.neckTop, 0.935, 1]) expect(layoutY(b, f) - layoutY(a, f)).toBeCloseTo(shift, 9);
  });

  it('are monotonic, so sections never cross, even at the slider extremes', () => {
    for (const p of [tall(65, 30), tall(125, 55), tall(65, 55), tall(125, 30)]) {
      let last = -Infinity;
      for (let f = 0; f <= 1; f += 0.01) {
        const y = layoutY(p, f);
        expect(y).toBeGreaterThan(last);
        last = y;
      }
    }
  });

  it.each([tall(95, 39), tall(65, 30), tall(125, 55), { ...tall(80, 50), heightCm: 150, chest: 78, waist: 60, hip: 84, thigh: 48 }])(
    'girth rings still equal the slider values at their stretched heights: %j',
    (p) => {
      const t = buildLoft(torsoSections(p));
      const tol = (v: number): number => v * 0.003;
      expect(Math.abs(ringPerimeterAt(t, layoutY(p, H.chest)) - p.chest)).toBeLessThan(tol(p.chest));
      expect(Math.abs(ringPerimeterAt(t, layoutY(p, H.waist)) - p.waist)).toBeLessThan(tol(p.waist));
      expect(Math.abs(ringPerimeterAt(t, layoutY(p, H.hip)) - p.hip)).toBeLessThan(tol(p.hip));
      expect(Math.abs(ringPerimeterAt(buildLoft(legSections(p)), layoutY(p, H.thigh)) - p.thigh)).toBeLessThan(tol(p.thigh));
    },
  );

  it('a longer leg lifts the waist and everything above it, and leaves the feet alone', () => {
    const short = tall(85, 38);
    const long = tall(105, 38);
    const waistY = (p: BodyParams): number => torsoSections(p).find((s) => s.girth === p.waist)!.y;
    expect(waistY(long) - waistY(short)).toBeCloseTo(20, 9);
    expect(neckSections(long)[1]!.y - neckSections(short)[1]!.y).toBeCloseTo(20, 9);
    expect(Math.min(...legSections(long).map((s) => s.y))).toBeCloseTo(Math.min(...legSections(short).map((s) => s.y)), 9);
    expect(topOf(buildLoft(legSections(long)))).toBeGreaterThan(topOf(buildLoft(legSections(short))));
  });

  it('a longer back lifts the shoulders and neck but not the waist or legs', () => {
    const short = tall(95, 34);
    const long = tall(95, 46);
    const waistY = (p: BodyParams): number => torsoSections(p).find((s) => s.girth === p.waist)!.y;
    expect(waistY(long)).toBeCloseTo(waistY(short), 9);
    expect(torsoSections(long).find((s) => s.aspect === 2.4)!.y).toBeGreaterThan(torsoSections(short).find((s) => s.aspect === 2.4)!.y + 8);
    expect(legSections(long).map((s) => s.y)).toEqual(legSections(short).map((s) => s.y));
  });

  it('figureTop is the body height unless the body is stretched', () => {
    expect(figureTop(base)).toBeCloseTo(base.heightCm, 9);
    // the layout's own proportions are 0.56 x height of leg and 0.23 x height of back
    expect(figureTop(tall(0.56 * base.heightCm, 0.23 * base.heightCm))).toBeCloseTo(base.heightCm, 9);
    expect(figureTop(tall(110, 45))).toBeCloseTo(base.heightCm + (110 - 0.56 * base.heightCm) + (45 - 0.23 * base.heightCm), 9);
  });

  it('the colour bands move with the body', () => {
    // Waist verdict colour must sit on the stretched waist ring, and no longer at the unstretched height.
    const p = tall(110, 45);
    const bands = zoneBandsFor(p).torso;
    const verdicts = { waist: 'tight' } as const;
    const atWaist = zoneColorAt(layoutY(p, H.waist), p.heightCm, bands, verdicts);
    atWaist.forEach((v, i) => expect(v).toBeCloseTo(VERDICT_COLOR.tight[i]!, 5));
    // the unstretched waist height is now 17+ cm from the band: at most a faint tint of the neutral colour
    zoneColorAt(p.heightCm * H.waist, p.heightCm, bands, verdicts).forEach((v, i) => expect(v).toBeCloseTo(NEUTRAL[i]!, 2));
    // the thigh band follows the leg
    const thigh = zoneColorAt(layoutY(p, ZONE_BANDS.leg[0].center), p.heightCm, zoneBandsFor(p).leg, { thigh: 'loose' });
    thigh.forEach((v, i) => expect(v).toBeCloseTo(VERDICT_COLOR.loose[i]!, 5));
  });

  it('bands are unchanged when neither length is given', () => {
    expect(zoneBandsFor(base).torso).toEqual(ZONE_BANDS.torso);
    expect(zoneBandsFor(base).leg).toEqual(ZONE_BANDS.leg);
  });

  it('meshes are valid at the slider extremes', () => {
    for (const p of [tall(65, 30), tall(125, 55)]) {
      for (const sections of [torsoSections(p), legSections(p), neckSections(p)]) {
        const mesh = buildLoft(sections);
        expect(mesh.positions.every(Number.isFinite)).toBe(true);
        expect(Math.max(...mesh.indices)).toBeLessThan(mesh.positions.length / 3);
      }
    }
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
