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
      // the neck follows the chest's frame (the chest with the sculpt's own bust on it), not the bust: see the regional morphs
      expect(ringPerimeter(ringAt(m.torso, layoutY(p, H.neckBase)).r)).toBeCloseTo(m.morph.chestFrame * 0.44, 4);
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

describe('regional morphs: each girth slider reshapes its own region', () => {
  const woman: BodyParams = { ...base, sex: 'female' };
  const man: BodyParams = { ...base, sex: 'male', heightCm: 178, chest: 98, waist: 84, hip: 98, thigh: 58, shoulder: 46, sleeve: 60, backLength: 41, legLength: 84 };
  /** Radii from the ring's own centre, so two bodies can be compared direction by direction. */
  const ringOf = (m: BodyModel, p: BodyParams, key: number): Ring => ringAt(m.torso, layoutY(p, key));
  const FRONT = RADIAL / 4;
  const BACK = (3 * RADIAL) / 4;
  /** The mean radius over a few samples round an index. */
  const around = (ring: Ring, k: number, spread = 2): number => {
    let sum = 0;
    for (let d = -spread; d <= spread; d++) sum += ring.r[(k + d + RADIAL) % RADIAL]!;
    return sum / (2 * spread + 1);
  };
  /** The two breasts: indices well off the centre line on both sides of the front. */
  const bust = (ring: Ring): number => (around(ring, 7) + around(ring, 25)) / 2;
  const side = (ring: Ring): number => (around(ring, 0) + around(ring, RADIAL / 2)) / 2;

  it('grows the bust, not the back, when the chest slider goes up', () => {
    for (const p of [woman, man]) {
      const small = buildBodyModel({ ...p, chest: p.chest - 8 });
      const large = buildBodyModel({ ...p, chest: p.chest + 14 });
      const a = ringOf(small, p, H.chest);
      const b = ringOf(large, p, H.chest);
      const grewBust = bust(b) - bust(a);
      const grewBack = around(b, BACK) - around(a, BACK);
      expect(grewBust).toBeGreaterThan(0.6);
      expect(grewBack).toBeLessThan(grewBust / 2); // the back moves by the frame's small share only
      expect(grewBack).toBeLessThan(p === woman ? 1 : 2); // a man's chest wall takes a bigger share than a woman's
    }
  });

  it('grows the bust much more than the back for a woman: about all of the change goes to the breasts', () => {
    const small = buildBodyModel({ ...woman, chest: 78 });
    const large = buildBodyModel({ ...woman, chest: 100 });
    const a = ringOf(small, woman, H.chest);
    const b = ringOf(large, woman, H.chest);
    expect(bust(b) - bust(a)).toBeGreaterThan(2.5);
    expect(around(b, BACK) - around(a, BACK)).toBeLessThan(0.8);
    // and the bust amount (the sculpt's breasts times this) rose, the frame hardly did
    expect(large.morph.bust.amount).toBeGreaterThan(small.morph.bust.amount + 0.8);
    expect(large.morph.bust.frame - small.morph.bust.frame).toBeLessThan(0.06);
  });

  it('leaves the rest of the body alone when the chest slider moves: the waist, the hip and the legs do not change', () => {
    const a = buildBodyModel({ ...woman, chest: 78 });
    const b = buildBodyModel({ ...woman, chest: 100 });
    for (const key of [H.waist, H.hip]) {
      const ra = ringOf(a, woman, key);
      const rb = ringOf(b, woman, key);
      ra.r.forEach((v, k) => expect(rb.r[k]!).toBeCloseTo(v, 6));
    }
    expect(a.legL.at(-1)!.r).toEqual(b.legL.at(-1)!.r);
  });

  it('grows the belly at the front and the sides, hardly the back, when the waist slider goes up', () => {
    for (const p of [woman, man]) {
      const slim = buildBodyModel({ ...p, waist: p.waist - 8 });
      const wide = buildBodyModel({ ...p, waist: p.waist + 16 });
      const a = ringOf(slim, p, H.waist);
      const b = ringOf(wide, p, H.waist);
      const grewFront = around(b, FRONT) - around(a, FRONT);
      const grewBack = around(b, BACK) - around(a, BACK);
      expect(grewFront).toBeGreaterThan(2);
      expect(grewBack).toBeLessThan(grewFront / 2);
      // the chest ring, a different region, is exactly as it was
      const ca = ringOf(slim, p, H.chest);
      const cb = ringOf(wide, p, H.chest);
      ca.r.forEach((v, k) => expect(cb.r[k]!).toBeCloseTo(v, 6));
    }
  });

  it('grows the hips at the sides and the seat, much less at the front, when the hip slider goes up', () => {
    for (const p of [woman, man]) {
      const narrow = buildBodyModel({ ...p, hip: p.hip - 8 });
      const wide = buildBodyModel({ ...p, hip: p.hip + 16 });
      const a = ringOf(narrow, p, H.hip);
      const b = ringOf(wide, p, H.hip);
      const grewSide = side(b) - side(a);
      const grewSeat = around(b, BACK) - around(a, BACK);
      const grewFront = around(b, FRONT) - around(a, FRONT);
      expect(grewSide).toBeGreaterThan(1.2);
      expect(grewSeat).toBeGreaterThan(1.2);
      expect(grewFront).toBeLessThan(Math.min(grewSide, grewSeat) * 0.7);
      // the waist ring is exactly as it was
      const wa = ringOf(narrow, p, H.waist);
      const wb = ringOf(wide, p, H.waist);
      wa.r.forEach((v, k) => expect(wb.r[k]!).toBeCloseTo(v, 6));
    }
  });

  it('changes nothing when every girth equals the sculpt\'s own: amounts at their native values, frames at 1', () => {
    const t = TEMPLATES.female;
    const girthAt = (landmark: number): number => {
      let best = t.torso.rings[0]!;
      for (const ring of t.torso.rings) if (Math.abs(ring.y - landmark) < Math.abs(best.y - landmark)) best = ring;
      return ringPerimeter(best.r);
    };
    const p: BodyParams = { ...woman, chest: girthAt(t.landmarks.chest), waist: girthAt(t.landmarks.waist), hip: girthAt(t.landmarks.hip) };
    const m = buildBodyModel(p);
    expect(m.morph.bust.amount).toBeCloseTo(1, 4);
    expect(m.morph.bust.frame).toBeCloseTo(1, 4);
    expect(m.morph.belly.amount).toBeCloseTo(0, 4);
    expect(m.morph.belly.frame).toBeCloseTo(1, 4);
    expect(m.morph.hip.amount).toBeCloseTo(0, 4);
    expect(m.morph.hip.frame).toBeCloseTo(1, 4);
  });

  it('lets the frame take over when a region reaches its limit, and still hits the girth exactly', () => {
    const huge = buildBodyModel({ ...woman, chest: 170 });
    const flat = buildBodyModel({ ...woman, chest: 55 });
    expect(huge.morph.bust.frame).toBeGreaterThan(1.1); // the bust is at its limit, so the ribs grew as well
    expect(flat.morph.bust.amount).toBe(0); // a flat chest, then the frame shrinks
    expect(flat.morph.bust.frame).toBeLessThan(1);
    expect(ringPerimeter(ringOf(huge, { ...woman, chest: 170 }, H.chest).r)).toBeCloseTo(170, 4);
    expect(ringPerimeter(ringOf(flat, { ...woman, chest: 55 }, H.chest).r)).toBeCloseTo(55, 4);
  });

  it('keeps every girth exact across the whole range of each slider, for every sex', () => {
    for (const sex of ['female', 'male', 'unspecified'] as const) {
      for (const chest of [60, 90, 125, 150]) {
        for (const waist of [50, 80, 130]) {
          for (const hip of [70, 110, 140]) {
            const p: BodyParams = { ...base, sex, chest, waist, hip };
            const m = buildBodyModel(p);
            expect(ringPerimeter(ringOf(m, p, H.chest).r)).toBeCloseTo(chest, 3);
            expect(ringPerimeter(ringOf(m, p, H.waist).r)).toBeCloseTo(waist, 3);
            expect(ringPerimeter(ringOf(m, p, H.hip).r)).toBeCloseTo(hip, 3);
            const sound = m.torso.every((ring) => ring.r.every((v) => Number.isFinite(v) && v > 0));
            expect(sound).toBe(true);
          }
        }
      }
    }
  });

  describe('the shape controls, like a character creator', () => {
    const shaped = (shape: NonNullable<BodyParams['shape']>, p: BodyParams = woman): { m: BodyModel; p: BodyParams } => {
      const q = { ...p, shape };
      return { m: buildBodyModel(q), p: q };
    };

    it('leave every girth slider exactly where it is, at both ends of every control', () => {
      for (const sex of ['female', 'male', 'unspecified'] as const) {
        for (const key of ['bustFullness', 'bustDrop', 'bellyHeight', 'seat'] as const) {
          for (const value of [-1, 0, 1]) {
            const { m, p } = shaped({ [key]: value }, { ...base, sex, chest: 96, waist: 78, hip: 104 });
            expect(ringPerimeter(ringOf(m, p, H.chest).r)).toBeCloseTo(96, 3);
            expect(ringPerimeter(ringOf(m, p, H.waist).r)).toBeCloseTo(78, 3);
            expect(ringPerimeter(ringOf(m, p, H.hip).r)).toBeCloseTo(104, 3);
            expect(m.torso.every((ring) => ring.r.every((v) => Number.isFinite(v) && v > 0))).toBe(true);
          }
        }
      }
    });

    it('do nothing at 0, and treat a missing control as 0', () => {
      const plain = buildBodyModel({ ...woman, chest: 96 });
      const zero = buildBodyModel({ ...woman, chest: 96, shape: { bustFullness: 0, bustDrop: 0, bellyHeight: 0, seat: 0 } });
      expect(zero.torso.map((r) => r.r)).toEqual(plain.torso.map((r) => r.r));
    });

    it('bust fullness moves the same chest girth between the breasts and the ribs', () => {
      const broad = shaped({ bustFullness: -1 }, { ...woman, chest: 96 });
      const full = shaped({ bustFullness: 1 }, { ...woman, chest: 96 });
      const a = ringOf(broad.m, broad.p, H.chest);
      const b = ringOf(full.m, full.p, H.chest);
      const projection = (ring: Ring): number => bust(ring) - around(ring, FRONT, 1); // how far the breasts stand out of the chest wall
      expect(projection(b)).toBeGreaterThan(projection(a) + 1); // the breasts stand out further...
      expect(around(b, BACK)).toBeLessThan(around(a, BACK) - 0.2); // ...and the back is narrower for it
      expect(full.m.morph.bust.amount).toBeGreaterThan(broad.m.morph.bust.amount);
      expect(full.m.morph.bust.frame).toBeLessThan(broad.m.morph.bust.frame);
    });

    it('bust drop changes the breasts below their fullest ring and nowhere else', () => {
      const lifted = shaped({ bustDrop: -1 }, { ...woman, chest: 100 });
      const low = shaped({ bustDrop: 1 }, { ...woman, chest: 100 });
      const apex = ringOf(lifted.m, lifted.p, H.chest);
      const apexLow = ringOf(low.m, low.p, H.chest);
      apex.r.forEach((v, k) => expect(apexLow.r[k]!).toBeCloseTo(v, 6)); // the measured ring is untouched
      const under = (m: BodyModel, p: BodyParams): number => bust(ringAt(m.torso, layoutY(p, H.underbust) + 2.2));
      expect(under(low.m, low.p)).toBeGreaterThan(under(lifted.m, lifted.p) + 0.5); // a low bust reaches further down
      // above the fullest ring and at the waist and the hip it is the same body
      const above = layoutY(woman, H.chest) + 4;
      ringAt(lifted.m.torso, above).r.forEach((v, k) => expect(ringAt(low.m.torso, above).r[k]!).toBeCloseTo(v, 6));
      for (const key of [H.waist, H.hip]) ringOf(lifted.m, lifted.p, key).r.forEach((v, k) => expect(ringOf(low.m, low.p, key).r[k]!).toBeCloseTo(v, 6));
    });

    it('belly height slides the fullest part of the belly up or down', () => {
      const high = shaped({ bellyHeight: -1 }, { ...woman, waist: 90 });
      const low = shaped({ bellyHeight: 1 }, { ...woman, waist: 90 });
      const front = (m: BodyModel, p: BodyParams, dy: number): number => around(ringAt(m.torso, layoutY(p, H.waist) + dy), FRONT);
      expect(front(high.m, high.p, 5)).toBeGreaterThan(front(low.m, low.p, 5) + 0.3); // above the waist: fuller when high
      expect(front(low.m, low.p, -6)).toBeGreaterThan(front(high.m, high.p, -6) + 0.3); // below it: fuller when low
      // the chest and the hip are exactly as they were
      for (const key of [H.chest, H.hip]) ringOf(high.m, high.p, key).r.forEach((v, k) => expect(ringOf(low.m, low.p, key).r[k]!).toBeCloseTo(v, 6));
    });

    it('seat moves the hips\' girth between the seat and the sides', () => {
      const sideways = shaped({ seat: -1 }, { ...woman, hip: 108 });
      const full = shaped({ seat: 1 }, { ...woman, hip: 108 });
      const a = ringOf(sideways.m, sideways.p, H.hip);
      const b = ringOf(full.m, full.p, H.hip);
      expect(around(b, BACK)).toBeGreaterThan(around(a, BACK) + 0.5);
      expect(side(b)).toBeLessThan(side(a) - 0.3);
    });

    it('look-only part sizes are met, and change only their own part', () => {
      const plain = buildBodyModel(woman);
      const arm = (m: BodyModel, p: BodyParams): number => ringPerimeter(ringAt(m.armL, -0.28 * armLength(p)).r);
      const thick = buildBodyModel({ ...woman, parts: { upperArm: 36, neck: 40, calf: 44 } });
      const thin = buildBodyModel({ ...woman, parts: { upperArm: 24, neck: 30, calf: 31 } });
      expect(thick.morph.parts).toEqual({ upperArm: 36, neck: 40, calf: 44 });
      expect(ringPerimeter(ringOf(thick, woman, H.neckBase).r)).toBeCloseTo(40, 3);
      expect(ringPerimeter(ringOf(thin, woman, H.neckBase).r)).toBeCloseTo(30, 3);
      expect(ringPerimeter(ringAt(thick.legL, layoutY(woman, H.calf)).r)).toBeCloseTo(44, 3);
      expect(ringPerimeter(ringAt(thin.legL, layoutY(woman, H.calf)).r)).toBeCloseTo(31, 3);
      expect(arm(thick, woman) / arm(thin, woman)).toBeGreaterThan(1.35); // 36 against 24
      // the thigh, the chest, the waist and the hip are still exact
      for (const m of [thick, thin]) {
        expect(ringPerimeter(ringAt(m.legL, layoutY(woman, H.thigh)).r)).toBeCloseTo(woman.thigh, 3);
        expect(ringPerimeter(ringOf(m, woman, H.chest).r)).toBeCloseTo(woman.chest, 3);
        expect(ringPerimeter(ringOf(m, woman, H.waist).r)).toBeCloseTo(woman.waist, 3);
        expect(ringPerimeter(ringOf(m, woman, H.hip).r)).toBeCloseTo(woman.hip, 3);
      }
      // a calf size leaves the arms and the torso below the neck alone
      const calfOnly = buildBodyModel({ ...woman, parts: { calf: 44 } });
      expect(calfOnly.armL.map((r) => r.r)).toEqual(plain.armL.map((r) => r.r));
      expect(calfOnly.torso.map((r) => r.r)).toEqual(plain.torso.map((r) => r.r));
    });

    it('the defaults the model reports for the parts are what an unset part has', () => {
      const plain = buildBodyModel(woman);
      const same = buildBodyModel({ ...woman, parts: plain.morph.parts });
      expect(same.torso.map((r) => r.r)).toEqual(plain.torso.map((r) => r.r));
      expect(same.armL.map((r) => r.r)).toEqual(plain.armL.map((r) => r.r));
      for (let i = 0; i < plain.legL.length; i++) for (let k = 0; k < RADIAL; k++) expect(same.legL[i]!.r[k]!).toBeCloseTo(plain.legL[i]!.r[k]!, 9);
    });
  });

  it('does not make the arms and the neck thicker because the bust is bigger', () => {
    const upperArm = (m: BodyModel, p: BodyParams): number => ringPerimeter(ringAt(m.armL, -0.28 * armLength(p)).r);
    const neck = (m: BodyModel, p: BodyParams): number => ringPerimeter(ringOf(m, p, H.neckBase).r);
    const a = buildBodyModel({ ...woman, chest: 80 });
    const b = buildBodyModel({ ...woman, chest: 110 });
    expect(upperArm(b, { ...woman, chest: 110 }) / upperArm(a, { ...woman, chest: 80 })).toBeLessThan(1.12); // the chest grew by 37%
    expect(neck(b, { ...woman, chest: 110 }) / neck(a, { ...woman, chest: 80 })).toBeLessThan(1.12);
  });

  it('stays smooth: what the regions add changes gently from one ring to the next, with no ledge where one fades', () => {
    // compare a big bust, belly and hip with the sculpt as it is: the difference is what the morphs add
    const t = TEMPLATES.female;
    const girthAt = (landmark: number): number => {
      let best = t.torso.rings[0]!;
      for (const ring of t.torso.rings) if (Math.abs(ring.y - landmark) < Math.abs(best.y - landmark)) best = ring;
      return ringPerimeter(best.r);
    };
    const native = buildBodyModel({ ...woman, chest: girthAt(t.landmarks.chest), waist: girthAt(t.landmarks.waist), hip: girthAt(t.landmarks.hip) });
    for (const sizes of [{ chest: 110, waist: 100, hip: 125 }, { chest: 100, waist: 58, hip: 100 }, { chest: 70, waist: 80, hip: 80 }]) {
      const m = buildBodyModel({ ...woman, ...sizes });
      let worst = 0;
      for (let i = 1; i < m.torso.length; i++) {
        const dy = m.torso[i]!.y - m.torso[i - 1]!.y;
        if (dy > 3 || dy < 1e-6) continue;
        for (let k = 0; k < RADIAL; k++) {
          const now = m.torso[i]!.r[k]! - native.torso[i]!.r[k]!;
          const before = m.torso[i - 1]!.r[k]! - native.torso[i - 1]!.r[k]!;
          worst = Math.max(worst, Math.abs(now - before) / Math.max(dy, 0.2));
        }
      }
      expect(worst).toBeLessThan(3); // cm of radius per cm of height: steeper than that would be a ledge
    }
  });
});

describe('the parts are joined, not just placed next to each other', () => {
  const bodies: Array<[string, BodyParams]> = [
    ...cases,
    ['a big bust and hips', { ...base, sex: 'female', chest: 120, hip: 120, shape: { bustFullness: 1, bustDrop: 0, bellyHeight: 0, seat: 1 } }],
    ['a broad, short-legged build', { ...base, sex: 'male', shoulder: 54, thigh: 75, legLength: 70 }],
    ['very wide hips over very full thighs', { ...base, sex: 'female', chest: 104, waist: 90, hip: 122, thigh: 72 }],
    ['full thighs on narrow hips', { ...base, sex: 'female', hip: 83, thigh: 66 }],
    ['a man with very wide hips and full thighs', { ...base, sex: 'male', chest: 110, waist: 100, hip: 128, thigh: 75 }],
  ];
  /** The point of a ring at angle index k. */
  const point = (ring: Ring, k: number): [number, number] => [
    ring.cx + ring.r[k]! * Math.cos((2 * Math.PI * k) / RADIAL),
    ring.cz + ring.r[k]! * Math.sin((2 * Math.PI * k) / RADIAL),
  ];
  /** How far a point lies outside a ring's outline, measured from that ring's centre (negative: inside), cm. */
  const outside = (p: [number, number], ring: Ring): number => {
    const dx = p[0] - ring.cx;
    const dz = p[1] - ring.cz;
    return Math.hypot(dx, dz) - ringRadiusAt(ring.r, Math.atan2(dz, dx));
  };
  /** The outermost x of a ring, cm. */
  const outerEdge = (ring: Ring): number => Math.max(...ring.r.map((_, k) => point(ring, k)[0]));
  /** How many rings round off the head's underside (below the sculpt's own lowest ring). */
  const CHIN_RINGS = 4;

  for (const [name, p] of bodies) {
    const m = buildBodyModel(p);

    it(`${name}: the top of each leg carries on the pelvis' outline, with no step where they meet`, () => {
      const rim = m.torso[0]!; // the pelvis' lowest ring
      const leg = ringAt(m.legL, rim.y);
      for (let k = 0; k < RADIAL; k++) {
        const [x, z] = point(leg, k);
        if (x < 3) continue; // the inner side faces the other leg: the crotch closes there
        // not poking out of the pelvis by more than a few millimetres (it would show as a ledge; only a thigh bigger than
        // the pelvis itself gets near that), and not sunk far below its surface (a groove)
        expect(outside([x, z], rim)).toBeLessThan(0.35);
        expect(outside([x, z], rim)).toBeGreaterThan(-0.8);
      }
    });

    it(`${name}: no groove in the outline between the widest part of the thigh and the hip`, () => {
      // a thigh wider than the pelvis' rim made the outline run in under the hip and out again, a ledge round the body
      const rim = m.torso[0]!.y;
      const hipY = layoutY(p, H.hip);
      const legs = m.legL.filter((ring) => ring.y < rim && ring.y >= rim - 12);
      const pelvis = m.torso.filter((ring) => ring.y >= rim && ring.y <= hipY);
      const widest = legs.reduce((best, ring) => (outerEdge(ring) > outerEdge(best) ? ring : best));
      const above = [...legs.filter((ring) => ring.y >= widest.y), ...pelvis].map(outerEdge);
      const lowest = Math.min(...above);
      const groove = Math.min(outerEdge(widest), outerEdge(pelvis[pelvis.length - 1]!)) - lowest;
      expect(groove).toBeLessThan(0.8);
    });

    it(`${name}: the outer edge of the leg does not dip on its way up into the hip`, () => {
      const from = layoutY(p, H.thigh) + 1;
      const hip = outerEdge(m.torso[0]!);
      let widest = 0;
      for (const ring of m.legL) {
        if (ring.y < from || ring.y > m.torso[0]!.y) continue;
        const edge = outerEdge(ring);
        // once the leg has started to widen towards the hip it does not narrow again (a groove round the hip), unless it
        // was already wider than the hip itself, which then closes round it
        expect(edge).toBeGreaterThan(Math.min(widest, hip) - 0.3);
        widest = Math.max(widest, edge);
      }
    });

    it(`${name}: the crotch dome closes the gap between the thighs without moving the outline of the hips`, () => {
      const [dome, bottom] = [m.torso[0]!, m.torso[2]!];
      expect(dome.y).toBeLessThan(bottom.y);
      // at the sides the dome keeps the width of the ring above it (within what its slope adds)
      expect(Math.abs(outerEdge(dome) - outerEdge(bottom))).toBeLessThan(0.9);
      // and in the middle it is smaller, so that the underside is closed
      expect(Math.min(...dome.r)).toBeLessThan(0.97 * Math.min(...bottom.r));
    });

    it(`${name}: the cap of each arm closes inside the shoulder, leaving no shelf on top of it`, () => {
      const top = m.armL[m.armL.length - 1]!; // arm coordinates: x outwards from the pivot, y up from it
      const torso = ringAt(m.torso, m.pivot.y + top.y);
      const shelf = m.pivot.x + outerEdge(top) - outerEdge(torso);
      expect(shelf).toBeLessThan(0.45);
    });

    it(`${name}: the head's underside starts inside the neck and narrows below the jaw, so the neck runs up into it`, () => {
      const neckTop = m.torso[m.torso.length - 1]!;
      const chin = m.head.rings[0]!;
      const jaw = m.head.rings[CHIN_RINGS]!; // the lowest ring of the head's own sculpt
      // its lowest ring is a good way down inside the neck, and no wider than half the neck round
      expect(chin.y).toBeLessThan(neckTop.y);
      expect(chin.y).toBeGreaterThan(neckTop.y - 8 * (p.heightCm / 165));
      expect(ringPerimeter(chin.r)).toBeLessThan(0.6 * ringPerimeter(ringAt(m.torso, chin.y).r));
      // and the rings widen steadily from there to the jaw (no ledge where the neck meets the head)
      for (let i = 1; i <= CHIN_RINGS; i++) expect(ringPerimeter(m.head.rings[i]!.r)).toBeGreaterThan(ringPerimeter(m.head.rings[i - 1]!.r));
      expect(ringPerimeter(jaw.r)).toBeGreaterThan(ringPerimeter(chin.r));
    });
  }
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
