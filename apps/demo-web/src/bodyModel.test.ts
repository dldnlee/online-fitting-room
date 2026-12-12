import { describe, expect, it } from 'vitest';
import { H, armLength, figureTop, layoutY, type BodyParams } from './bodyGeometry';
import {
  RADIAL,
  TEMPLATES,
  blendTemplates,
  buildBodyModel,
  heightMap,
  profileLoft,
  ringAt,
  ringPerimeter,
  ringRadiusAt,
  ringWidth,
  type BodyModel,
  type Ring,
} from './bodyModel';

const base: BodyParams = {
  heightCm: 165,
  chest: 86,
  waist: 71,
  hip: 93,
  thigh: 54,
  shoulder: 39,
  sleeve: 53,
  backLength: 38,
  legLength: 95,
};

const cases: Array<[string, BodyParams]> = [
  ['female', { ...base, sex: 'female' }],
  [
    'male',
    { ...base, sex: 'male', heightCm: 178, chest: 98, waist: 84, hip: 98, thigh: 58, shoulder: 46, sleeve: 60, backLength: 41, legLength: 84 },
  ],
  [
    'a small female',
    { ...base, sex: 'female', heightCm: 150, chest: 74, waist: 58, hip: 82, thigh: 44, shoulder: 34, sleeve: 48, backLength: 34, legLength: 70 },
  ],
  [
    'a large male',
    { ...base, sex: 'male', heightCm: 195, chest: 130, waist: 125, hip: 125, thigh: 75, shoulder: 54, sleeve: 65, backLength: 45, legLength: 92 },
  ],
  ['an unusual shape', { ...base, sex: 'female', chest: 120, waist: 60, hip: 85, thigh: 70, legLength: 110, backLength: 30 }],
  ['no sex given', { ...base, sex: 'unspecified' }],
  ['no sex field at all', { ...base }],
];

function allRings(m: BodyModel): Array<[string, Ring[]]> {
  return [
    ['torso', m.torso],
    ['left leg', m.legL],
    ['right leg', m.legR],
    ['left arm', m.armL],
    ['right arm', m.armR],
    ['head', m.head.rings],
  ];
}

describe('the sculpted templates', () => {
  for (const sex of ['female', 'male'] as const) {
    const t = TEMPLATES[sex];

    it(`${sex}: has the landmarks in order, from the ankle up to the neck`, () => {
      const lm = t.landmarks;
      const order = [lm.ankle, lm.calf, lm.knee, lm.thigh, lm.crotch, lm.hip, lm.waist, lm.underbust, lm.chest, lm.shoulder, lm.neckBase, lm.neckTop];
      for (let i = 1; i < order.length; i++) expect(order[i]!).toBeGreaterThan(order[i - 1]!);
      expect(lm.neckTop).toBeLessThan(t.height);
    });

    it(`${sex}: has ${RADIAL} finite, positive radii in every ring, sorted from the bottom up`, () => {
      for (const rings of [t.torso.rings, t.leg.rings]) {
        for (const ring of rings) {
          expect(ring.r).toHaveLength(RADIAL);
          for (const v of ring.r) expect(v).toBeGreaterThan(0);
        }
        for (let i = 1; i < rings.length; i++) expect(rings[i]!.y).toBeGreaterThan(rings[i - 1]!.y);
      }
      for (const ring of t.arm.rings) {
        expect(ring.r).toHaveLength(RADIAL);
        for (const v of ring.r) expect(v).toBeGreaterThan(0);
      }
      for (const ring of t.head.rings) {
        expect(ring.r).toHaveLength(RADIAL);
        for (const v of ring.r) expect(v).toBeGreaterThan(0);
      }
    });

    it(`${sex}: has a foot below the ankle, a hand beyond the wrist and a head above the neck`, () => {
      expect(t.leg.rings[0]!.y).toBeLessThan(1); // the sole
      expect(t.leg.footTop).toBeGreaterThan(t.leg.rings[0]!.y);
      expect(t.leg.footTop).toBeLessThan(t.landmarks.ankle);
      expect(t.arm.handT).toBeCloseTo(t.arm.length, 6);
      expect(t.arm.rings.at(-1)!.t).toBeGreaterThan(t.arm.handT + 10); // fingertips well past the wrist
      for (let i = 1; i < t.arm.rings.length; i++) expect(t.arm.rings[i]!.t).toBeGreaterThan(t.arm.rings[i - 1]!.t);
      const head = t.head.rings;
      for (let i = 1; i < head.length; i++) expect(head[i]!.y).toBeGreaterThan(head[i - 1]!.y);
      expect(head[0]!.y).toBeLessThan(t.landmarks.neckTop);
      expect(head.at(-1)!.y).toBeGreaterThan(t.height - 1.5); // up to the crown
    });

    it(`${sex}: has the hip near 0.5 to 0.55 of the height, and the crotch below it`, () => {
      expect(t.landmarks.hip / t.height).toBeGreaterThan(0.5);
      expect(t.landmarks.hip / t.height).toBeLessThan(0.55);
      expect(t.landmarks.crotch).toBeLessThan(t.landmarks.hip);
    });
  }
});

describe('buildBodyModel', () => {
  describe.each(cases)('%s', (_name, p) => {
    const m = buildBodyModel(p);

    it('hits every girth slider exactly (it is measured on the ring, in cm)', () => {
      const at = (rings: Ring[], key: number): number => ringPerimeter(ringAt(rings, layoutY(p, key)).r);
      expect(at(m.torso, H.hip)).toBeCloseTo(p.hip, 4);
      expect(at(m.torso, H.waist)).toBeCloseTo(p.waist, 4);
      expect(at(m.torso, H.chest)).toBeCloseTo(p.chest, 4);
      expect(at(m.legL, H.thigh)).toBeCloseTo(p.thigh, 4);
      expect(at(m.legR, H.thigh)).toBeCloseTo(p.thigh, 4);
    });

    it('is as wide at the shoulder as the slider says, and has a neck of the usual proportion', () => {
      const shoulder = ringAt(m.torso, layoutY(p, H.shoulder));
      expect(ringWidth(shoulder.r)).toBeCloseTo(p.shoulder!, 4);
      expect(ringPerimeter(ringAt(m.torso, layoutY(p, H.neckBase)).r)).toBeCloseTo(p.chest * 0.44, 4);
      expect(m.shoulderHalfWidth).toBeCloseTo(p.shoulder! / 2, 4);
    });

    it('puts the landmarks where layoutY puts them', () => {
      expect(m.crotchY).toBeCloseTo(layoutY(p, H.crotch), 6);
      expect(m.head.cy).toBeGreaterThan(layoutY(p, H.neckTop));
    });

    it('has no NaN anywhere, and rings that climb strictly', () => {
      for (const [, rings] of allRings(m)) {
        for (const ring of rings) {
          expect(Number.isFinite(ring.y) && Number.isFinite(ring.cx) && Number.isFinite(ring.cz)).toBe(true);
          for (const v of ring.r) {
            expect(Number.isFinite(v)).toBe(true);
            expect(v).toBeGreaterThan(0);
          }
        }
        for (let i = 1; i < rings.length; i++) expect(rings[i]!.y).toBeGreaterThan(rings[i - 1]!.y);
      }
    });

    it('stands on the floor, with its head where the camera framing expects it', () => {
      expect(m.legL[0]!.y).toBe(0);
      expect(m.legR[0]!.y).toBe(0);
      expect(Math.abs(m.head.cy + m.head.ry - figureTop(p))).toBeLessThan(0.05 * p.heightCm);
      expect(Math.abs(m.head.rings.at(-1)!.y - figureTop(p))).toBeLessThan(0.05 * p.heightCm);
    });

    it('has feet: long from heel to toes, pointing forward, and clear of each other', () => {
      const sole = m.legL[0]!;
      const length = (ring: Ring): number => {
        const zs = ring.r.map((v, k) => ring.cz + v * Math.sin((2 * Math.PI * k) / RADIAL));
        return Math.max(...zs) - Math.min(...zs);
      };
      const ankle = ringAt(m.legL, layoutY(p, H.ankle) + 3);
      expect(length(sole)).toBeGreaterThan(0.1 * p.heightCm); // a foot is about 15% of the height
      expect(length(sole)).toBeGreaterThan(2 * ringWidth(sole.r)); // longer than twice its width
      expect(Math.max(...sole.r.map((v, k) => sole.cz + v * Math.sin((2 * Math.PI * k) / RADIAL)))).toBeGreaterThan(
        ankle.cz + ringRadiusAt(ankle.r, Math.PI / 2),
      ); // the toes are ahead of the ankle's front
    });

    it('has a head that sits on the neck: its widest ring is wider than the neck and its top is a crown', () => {
      const widest = Math.max(...m.head.rings.map((r) => ringWidth(r.r)));
      expect(widest).toBeGreaterThan(ringWidth(ringAt(m.torso, layoutY(p, H.neckBase)).r) * 0.8);
      expect(widest).toBeLessThan(0.2 * p.heightCm);
      const top = m.head.rings.at(-1)!;
      expect(ringWidth(top.r)).toBeLessThan(0.4 * widest);
    });

    it('keeps the legs apart and the left one on the left (x > 0)', () => {
      for (const ring of m.legL) {
        const inner = Math.min(...ring.r.map((v, k) => ring.cx + v * Math.cos((2 * Math.PI * k) / RADIAL)));
        expect(inner).toBeGreaterThan(0);
      }
    });

    it('mirrors the right leg and the right arm exactly', () => {
      m.legL.forEach((ring, i) => {
        const other = m.legR[i]!;
        expect(other.cx).toBeCloseTo(-ring.cx, 9);
        expect(other.cz).toBeCloseTo(ring.cz, 9);
        expect(ringPerimeter(other.r)).toBeCloseTo(ringPerimeter(ring.r), 9);
      });
      expect(m.armR).toHaveLength(m.armL.length);
    });

    it('hangs the arm from the shoulder, with a hand that reaches the arm length', () => {
      expect(m.pivot.x).toBeGreaterThan(0);
      expect(m.pivot.x).toBeLessThan(m.shoulderHalfWidth);
      // the straightened arm has a ring exactly at the arm length (the wrist), and the hand carries on below it
      expect(Math.min(...m.armL.map((r) => Math.abs(-r.y - armLength(p))))).toBeLessThan(1e-6);
      const tip = m.armL[0]!;
      expect(-tip.y).toBeGreaterThan(armLength(p) + 0.08 * p.heightCm); // a hand is about 11% of the height long
      expect(-tip.y).toBeLessThan(armLength(p) + 0.16 * p.heightCm);
      const wristRing = ringAt(m.armL, -armLength(p));
      expect(ringWidth(tip.r)).toBeLessThan(ringWidth(wristRing.r));
    });
  });

  it('gives a man and a woman of the same measurements different bodies', () => {
    const woman = buildBodyModel({ ...base, sex: 'female' });
    const man = buildBodyModel({ ...base, sex: 'male' });
    const at = (m: BodyModel, key: number): Ring => ringAt(m.torso, layoutY(base, key));
    // the same girths, but not the same shape: a different depth at the chest or the hip
    const depth = (ring: Ring): number => Math.max(...ring.r.map((v, k) => ring.cz + v * Math.sin((2 * Math.PI * k) / RADIAL)));
    expect(Math.abs(depth(at(woman, H.chest)) - depth(at(man, H.chest)))).toBeGreaterThan(0.05);
  });

  it('keeps every slider exact while one slider moves the others', () => {
    // the chest ring is measured while the hip and the thigh change: they must not disturb each other
    for (const hip of [80, 93, 120]) {
      for (const thigh of [44, 54, 72]) {
        const p = { ...base, hip, thigh };
        const m = buildBodyModel(p);
        expect(ringPerimeter(ringAt(m.torso, layoutY(p, H.chest)).r)).toBeCloseTo(p.chest, 4);
        expect(ringPerimeter(ringAt(m.torso, layoutY(p, H.hip)).r)).toBeCloseTo(hip, 4);
        expect(ringPerimeter(ringAt(m.legL, layoutY(p, H.thigh)).r)).toBeCloseTo(thigh, 4);
      }
    }
  });
});

describe('blendTemplates', () => {
  const { female, male } = TEMPLATES;
  const half = blendTemplates(female, male, 0.5);

  it('puts each landmark, the height and the head halfway between the two', () => {
    for (const k of Object.keys(female.landmarks) as Array<keyof typeof female.landmarks>) {
      expect(half.landmarks[k]).toBeCloseTo((female.landmarks[k] + male.landmarks[k]) / 2, 9);
    }
    expect(half.height).toBeCloseTo((female.height + male.height) / 2, 9);
    expect(half.head.ry).toBeCloseTo((female.head.ry + male.head.ry) / 2, 9);
  });

  it('is the woman at 0 and the man at 1 (landmarks and the size of the rings)', () => {
    const w = blendTemplates(female, male, 0);
    const m = blendTemplates(female, male, 1);
    expect(w.landmarks.waist).toBeCloseTo(female.landmarks.waist, 9);
    expect(m.landmarks.waist).toBeCloseTo(male.landmarks.waist, 9);
    const at = (t: typeof half, key: 'waist' | 'chest'): number => {
      const ring = t.torso.rings.reduce((best, r) => (Math.abs(r.y - t.landmarks[key]) < Math.abs(best.y - t.landmarks[key]) ? r : best));
      return ringPerimeter(ring.r);
    };
    expect(at(w, 'chest')).toBeCloseTo(at(female, 'chest'), 6);
    expect(at(m, 'chest')).toBeCloseTo(at(male, 'chest'), 1);
  });

  it('keeps its rings in order and has a ring exactly at each control landmark', () => {
    for (const rings of [half.torso.rings, half.leg.rings]) {
      for (let i = 1; i < rings.length; i++) expect(rings[i]!.y).toBeGreaterThan(rings[i - 1]!.y);
    }
    for (const k of ['hip', 'waist', 'chest', 'shoulder', 'neckBase'] as const) {
      expect(Math.min(...half.torso.rings.map((r) => Math.abs(r.y - half.landmarks[k])))).toBeLessThan(1e-6);
    }
    expect(Math.min(...half.leg.rings.map((r) => Math.abs(r.y - half.landmarks.thigh)))).toBeLessThan(1e-6);
  });

  it('is what a body with no sex given is built from', () => {
    const a = buildBodyModel({ ...base, sex: 'unspecified' });
    expect(a.template.sex).toBe('unspecified');
    expect(a.template.height).toBeCloseTo(half.height, 9);
  });
});

describe('heightMap', () => {
  it('carries each template landmark to the height layoutY gives it, in order', () => {
    const p = { ...base, sex: 'female' as const, legLength: 105, backLength: 44 };
    const t = TEMPLATES.female;
    const warp = heightMap(p, t);
    expect(warp(t.landmarks.crotch)).toBeCloseTo(layoutY(p, H.crotch), 6);
    expect(warp(t.landmarks.waist)).toBeCloseTo(layoutY(p, H.waist), 6);
    expect(warp(t.landmarks.neckBase)).toBeCloseTo(layoutY(p, H.neckBase), 6);
    expect(warp(0)).toBe(0);
    for (let y = 1; y <= t.height; y++) expect(warp(y)).toBeGreaterThan(warp(y - 1));
  });
});

describe('profileLoft', () => {
  const m = buildBodyModel({ ...base, sex: 'female' });
  const mesh = profileLoft(m.torso);

  it('has one vertex per radial sample of each ring, plus the two cap centres', () => {
    expect(mesh.radial).toBe(RADIAL);
    expect(mesh.positions.length / 3).toBe(m.torso.length * RADIAL + 2);
    expect(mesh.ys.length).toBe(mesh.positions.length / 3);
  });

  it('puts each ring at its own height, with the cap centres on the end rings', () => {
    m.torso.forEach((ring, i) => {
      expect(mesh.ys[i * RADIAL]!).toBeCloseTo(ring.y, 4);
      expect(mesh.positions[(i * RADIAL) * 3 + 1]!).toBeCloseTo(ring.y, 4);
    });
    expect(mesh.ys[m.torso.length * RADIAL]!).toBeCloseTo(m.torso[0]!.y, 4);
    expect(mesh.ys[m.torso.length * RADIAL + 1]!).toBeCloseTo(m.torso.at(-1)!.y, 4);
  });

  it('only refers to vertices that exist, and faces outwards', () => {
    for (const i of mesh.indices) expect(i).toBeLessThan(mesh.positions.length / 3);
    let outward = 0;
    let total = 0;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [i, j, k] = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
      const v = (n: number): number[] => [mesh.positions[n * 3]!, mesh.positions[n * 3 + 1]!, mesh.positions[n * 3 + 2]!];
      const [a, b, c] = [v(i), v(j), v(k)] as [number[], number[], number[]];
      const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
      const w = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
      if (Math.hypot(n[0]!, n[1]!, n[2]!) < 1e-9) continue;
      const cx = (a[0]! + b[0]! + c[0]!) / 3;
      const cz = (a[2]! + b[2]! + c[2]!) / 3;
      // the side wall only (the end caps are edge-on to the horizontal test): away from the middle of the body
      if (Math.abs(n[1]!) > 0.5 * Math.hypot(n[0]!, n[1]!, n[2]!)) continue;
      total++;
      if (n[0]! * cx + n[2]! * (cz - 2) > 0) outward++;
    }
    expect(total).toBeGreaterThan(1000);
    expect(outward).toBe(total);
  });
});

describe('ring helpers', () => {
  it('reads the radius at any angle by interpolating between the samples', () => {
    const r = Array.from({ length: RADIAL }, (_, k) => 10 + (k % 2));
    expect(ringRadiusAt(r, 0)).toBeCloseTo(10, 9);
    expect(ringRadiusAt(r, (2 * Math.PI) / RADIAL / 2)).toBeCloseTo(10.5, 9);
    expect(ringRadiusAt(r, 2 * Math.PI)).toBeCloseTo(10, 9);
    expect(ringRadiusAt(r, -2 * Math.PI / RADIAL)).toBeCloseTo(r[RADIAL - 1]!, 9);
  });

  it('measures a circle: perimeter 2 pi r, width 2 r', () => {
    const circle = new Array<number>(RADIAL).fill(10);
    expect(ringPerimeter(circle)).toBeCloseTo(2 * Math.PI * 10, 0);
    expect(ringPerimeter(circle)).toBeLessThan(2 * Math.PI * 10); // a polygon inside the circle
    expect(ringWidth(circle)).toBeCloseTo(20, 9);
  });

  it('interpolates a ring between its neighbours and holds the ends', () => {
    const rings: Ring[] = [
      { y: 0, cx: 0, cz: 0, r: new Array<number>(RADIAL).fill(10) },
      { y: 10, cx: 2, cz: 4, r: new Array<number>(RADIAL).fill(20) },
    ];
    const mid = ringAt(rings, 5);
    expect(mid.cx).toBeCloseTo(1, 9);
    expect(mid.cz).toBeCloseTo(2, 9);
    expect(mid.r[0]!).toBeCloseTo(15, 9);
    expect(ringAt(rings, -5)).toBe(rings[0]);
    expect(ringAt(rings, 50)).toBe(rings[1]);
  });
});
