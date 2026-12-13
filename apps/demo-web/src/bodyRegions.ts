/**
 * REGIONAL BODY MORPHS (pure maths, no WebGL).
 *
 * The girth sliders used to scale a whole ring evenly, so a bigger chest made the back and the ribs bigger too.
 * A character creator does it differently: the bust slider grows the bust, the waist slider the belly, the hip
 * slider the hips and the seat. This file is that logic.
 *
 * Each of the three girths (chest, waist, hip) is split into a REGION and the FRAME:
 *
 *   ring(y) = frame(y) * base(y)  +  amount * field(y)
 *
 * - `base` is the template ring without the region (for the bust: the ring with the breasts taken off, see
 *   bustField; for the belly and the hips: the template ring itself).
 * - `field` is how much the region sticks out of it, per angle and per height: the breasts' own shape measured from
 *   the sculpt, or a smooth bump over the belly's or the hips' part of the ring and range of heights.
 * - `frame` is a plain scale of the ring (ribs, back, pelvis). It only takes a small share of a change, so a
 *   bigger bust leaves the back where it is.
 *
 * The girth the slider asks for is still met exactly, at the ring that carries it: `solveControl` first gives the
 * region its share of the change, then lets the frame take up whatever is left.
 *
 * Units: cm, in the template's own heights. Angles: index k = RADIAL / 4 points to the front.
 */
import { COS, RADIAL, SIN, ringPerimeter } from './ringMath';
import type { BodyShape } from './bodyGeometry';
import type { BodyTemplate } from './bodyModel';

/** What does not depend on the shape controls: one entry per torso ring of a template, in the order of `template.torso.rings`. */
export interface RegionFields {
  /** Height of each ring, and the height of the bust's fullest ring (the template's chest landmark), template cm. */
  ys: number[];
  bustApexY: number;
  /** Where the measured breasts start (the ring under them) and end (the ring above them). Zero field at both. */
  bustLowY: number;
  bustTopY: number;
  /** How high a bust that has grown may reach: just under the shoulder line, so it never climbs onto the shoulders. */
  bustCeilingY: number;
  /** Lowest ring that can hold part of a bust that has grown and hangs lower. */
  bustFloorY: number;
  /** The ring without its breasts: where the chest would be if it were flat. */
  flat: number[][];
  /** How far the breasts stand out of `flat`, as the sculpt has them. Zero outside the breasts' heights. */
  bust: number[][];
}

/** The belly's and the hips' fields, which the shape controls reshape: a smooth bump per ring, 1 at its fullest. */
export interface RegionKernels {
  belly: number[][];
  hip: number[][];
}

/** A shape control clamped to -1..1 (absent: 0, the sculpt as it is). */
export const shapeValue = (x: number | undefined): number => Math.min(1, Math.max(-1, x ?? 0));

/**
 * The share of a chest change that goes to the bust, moved by the 'bust fullness' control: at -1 the ribs and the
 * back carry most of it (a broader build), at +1 the bust carries all of it.
 */
export function bustShareOf(setup: RegionSetup, fullness: number | undefined): number {
  const x = shapeValue(fullness);
  const share = setup.share.bust;
  return x < 0 ? share + x * (share - 0.3) : share + x * (1 - share);
}

export interface RegionLimits {
  min: number;
  max: number;
}

/** How a change of a girth is split between the region and the frame, and how far a region may go (before the frame takes over). */
export interface RegionSetup {
  share: { bust: number; belly: number; hip: number };
  /** Bust: a multiple of the template's own breasts (1 = as sculpted, 0 = flat). Belly and hip: cm out of the ring. */
  limits: { bust: RegionLimits; belly: RegionLimits; hip: RegionLimits };
}

const FEMALE: RegionSetup = {
  share: { bust: 0.85, belly: 0.7, hip: 0.75 },
  limits: { bust: { min: 0, max: 3.2 }, belly: { min: -3.5, max: 12 }, hip: { min: -3.5, max: 9 } },
};
const MALE: RegionSetup = {
  share: { bust: 0.4, belly: 0.75, hip: 0.6 },
  limits: { bust: { min: 0, max: 3 }, belly: { min: -3.5, max: 13 }, hip: { min: -3.5, max: 8 } },
};

/** Women carry change in the bust and the hips, men in the chest wall and the belly; no sex given: halfway. */
export function regionSetupFor(sex: BodyTemplate['sex']): RegionSetup {
  if (sex === 'female') return FEMALE;
  if (sex === 'male') return MALE;
  const mix = (a: number, b: number): number => (a + b) / 2;
  const mixLimits = (a: RegionLimits, b: RegionLimits): RegionLimits => ({ min: mix(a.min, b.min), max: mix(a.max, b.max) });
  return {
    share: { bust: mix(FEMALE.share.bust, MALE.share.bust), belly: mix(FEMALE.share.belly, MALE.share.belly), hip: mix(FEMALE.share.hip, MALE.share.hip) },
    limits: {
      bust: mixLimits(FEMALE.limits.bust, MALE.limits.bust),
      belly: mixLimits(FEMALE.limits.belly, MALE.limits.belly),
      hip: mixLimits(FEMALE.limits.hip, MALE.limits.hip),
    },
  };
}

/** The ring may never be pushed in below this share of its frame (a deep waist would otherwise cross itself). */
const FLOOR = 0.3;

/** Vertical blur of the measured breasts, cm (a gaussian's sigma). */
const BUST_BLUR = 0.9;

// --- shapes ------------------------------------------------------------------------------------------------------

const FRONT = RADIAL / 4;

/** Angle from the front, radians, 0..pi, for ring index k. */
function fromFront(k: number): number {
  const diff = (((k - FRONT) % RADIAL) + RADIAL) % RADIAL;
  return (Math.min(diff, RADIAL - diff) * 2 * Math.PI) / RADIAL;
}

/** Angle from the nearer side (the x axis), radians, 0..pi/2. */
function fromSide(k: number): number {
  return Math.acos(Math.min(1, Math.abs(COS[k]!)));
}

/** cos^2 bell: 1 at the centre, 0 at `half` and beyond, smooth. */
function bell(distance: number, half: number): number {
  if (distance >= half) return 0;
  const c = Math.cos((Math.PI / 2) * (distance / half));
  return c * c;
}

/** Window in height with its own reach above and below the centre. */
function windowAt(y: number, centre: number, up: number, down: number): number {
  const dy = y - centre;
  return dy >= 0 ? bell(dy, up) : bell(-dy, down);
}

const deg = (d: number): number => (d * Math.PI) / 180;

/** The belly: full at the front, a share of it round the sides (the waist's roll), hardly any at the back. */
function bellyAngle(k: number): number {
  const front = bell(fromFront(k), deg(80));
  const sides = bell(fromSide(k), deg(50)) * 0.35;
  const back = bell(Math.PI - fromFront(k), deg(60)) * 0.12;
  return front + sides + back;
}

/**
 * The hips: the sides, and the seat behind them; the front only a little. `seat` (-1..1) moves the weight between
 * the two: at +1 the seat is fuller and the sides less so, at -1 it is the other way round.
 */
function hipAngle(k: number, seat: number): number {
  const sides = bell(fromSide(k), deg(55)) * (1 - 0.5 * seat);
  const behind = bell(Math.PI - fromFront(k), deg(65)) * (0.85 + 0.5 * seat);
  const front = bell(fromFront(k), deg(60)) * 0.12;
  return sides + behind + front;
}

/** Share of the bust that is kept at an angle: all of it within 55 degrees of the front, none beyond 85. */
function bustAngle(k: number): number {
  const a = fromFront(k);
  const lo = deg(55);
  const hi = deg(85);
  if (a <= lo) return 1;
  if (a >= hi) return 0;
  const u = (a - lo) / (hi - lo);
  return 1 - u * u * (3 - 2 * u);
}

const cache = new WeakMap<BodyTemplate, RegionFields>();

/**
 * The region fields of a template (computed once per template).
 *
 * The bust is measured from the sculpt itself: between the ring just under the breasts and the ring above them, a
 * flat chest would run in a straight line from one to the other, at each angle. What stands out of that line,
 * in the front part of the ring, is the breasts. Taking it away leaves `flat`; putting back `amount` times of it
 * gives a bust of that many times the sculpt's own, with its own two-lobed shape.
 */
export function regionFields(template: BodyTemplate): RegionFields {
  const cached = cache.get(template);
  if (cached) return cached;

  const lm = template.landmarks;
  const rings = template.torso.rings;
  const ys = rings.map((r) => r.y);
  const nearest = (y: number): number => {
    let best = 0;
    for (let i = 1; i < ys.length; i++) if (Math.abs(ys[i]! - y) < Math.abs(ys[best]! - y)) best = i;
    return best;
  };

  const bustLo = nearest(lm.underbust - 0.8);
  const bustHi = nearest(lm.chest + 1.5 * (lm.chest - lm.underbust));
  const lo = rings[bustLo]!;
  const hi = rings[bustHi]!;
  const raw = rings.map((ring, i) => {
    const b = new Array<number>(RADIAL).fill(0);
    if (i > bustLo && i < bustHi) {
      const s = (ring.y - lo.y) / (hi.y - lo.y);
      for (let k = 0; k < RADIAL; k++) {
        const line = lo.r[k]! + (hi.r[k]! - lo.r[k]!) * s;
        b[k] = Math.max(0, ring.r[k]! - line) * bustAngle(k);
      }
    }
    return b;
  });

  // The sculpt's breasts come to a point at the fullest ring (the nipple). Blurred a little up and down, what stands
  // out is the breast itself and not its tip, so a bigger bust stays round instead of turning into a cone. The tip
  // stays in `flat`, at its own size: nipples do not grow with the breast.
  const bust = ys.map((y, i) => {
    if (i <= bustLo || i >= bustHi) return raw[i]!;
    const sum = new Array<number>(RADIAL).fill(0);
    let weights = 0;
    for (let j = 0; j < ys.length; j++) {
      const d = ys[j]! - y;
      if (Math.abs(d) > 3 * BUST_BLUR) continue;
      const w = Math.exp(-(d * d) / (2 * BUST_BLUR * BUST_BLUR));
      weights += w;
      const row = raw[j]!;
      for (let k = 0; k < RADIAL; k++) sum[k]! += w * row[k]!;
    }
    return sum.map((v) => v / weights);
  });
  const flat = rings.map((ring, i) => ring.r.map((v, k) => v - bust[i]![k]!));

  const fields: RegionFields = {
    ys,
    bustApexY: rings[nearest(lm.chest)]!.y,
    bustLowY: lo.y,
    bustTopY: hi.y,
    bustCeilingY: Math.max(hi.y, lm.shoulder - 0.5),
    bustFloorY: lm.underbust - 0.45 * (lm.underbust - lm.waist),
    flat,
    bust,
  };
  cache.set(template, fields);
  return fields;
}

/**
 * The belly's and the hips' fields for a template and the shape controls.
 *
 * Both are bumps with compact support (exactly zero outside their range of heights), and the ranges are kept clear
 * of the other regions' measured rings (the belly's is zero at the chest and the hip, the hips' at the waist), so a
 * region's own girth can be solved on its own ring. `bellyHeight` slides where the belly is fullest between its
 * fixed top and bottom (the range does not move), `seat` weighs the seat against the sides of the hips.
 */
export function regionKernels(template: BodyTemplate, ys: readonly number[], shape: BodyShape | undefined): RegionKernels {
  const lm = template.landmarks;
  const waistToHip = lm.waist - lm.hip;
  const bellyTop = lm.waist + 0.35 * waistToHip;
  const bellyBottom = lm.waist - 0.8 * waistToHip;
  const bellyCentre = lm.waist - 0.15 * waistToHip - shapeValue(shape?.bellyHeight) * 0.25 * waistToHip;
  const hipCentre = lm.hip - 0.05 * waistToHip;
  const seat = shapeValue(shape?.seat);

  const bellyRow = Array.from({ length: RADIAL }, (_, k) => bellyAngle(k));
  const hipRow = Array.from({ length: RADIAL }, (_, k) => hipAngle(k, seat));
  const belly = ys.map((y) => {
    const w = windowAt(y, bellyCentre, bellyTop - bellyCentre, bellyCentre - bellyBottom);
    return bellyRow.map((v) => w * v);
  });
  const hip = ys.map((y) => {
    const w = windowAt(y, hipCentre, 0.5 * waistToHip, 0.5 * waistToHip);
    return hipRow.map((v) => w * v);
  });
  return { belly, hip };
}

/** The measured bust field at height `y` (between two rings: linear). */
function bustAtHeight(fields: RegionFields, y: number): number[] {
  const ys = fields.ys;
  let j = 0;
  while (j < ys.length - 2 && ys[j + 1]! < y) j++;
  const a = fields.bust[j]!;
  const b = fields.bust[j + 1]!;
  const u = Math.min(1, Math.max(0, (y - ys[j]!) / (ys[j + 1]! - ys[j]!)));
  return a.map((v, k) => v + (b[k]! - v) * u);
}

const smoothstep = (x: number): number => {
  const u = Math.min(1, Math.max(0, x));
  return u * u * (3 - 2 * u);
};

/**
 * The bust's field at ring `i` for a bust of `amount` times the sculpt's own.
 *
 * A bigger breast is bigger in height too, not only in how far it stands out, or it would turn into a cone. So the
 * measured field is stretched along the height, about the fullest ring: downwards a lot (it hangs, and the fold under
 * it does not get steeper with size), upwards less (the upper chest stays flat), and the top of it is eased out so
 * that it does not end in a shelf. A smaller bust is squeezed the other way. At the fullest ring, where the girth
 * is measured, and at 1 (the sculpt as it is) the field is exactly as measured.
 *
 * `drop` (-1 lifted and round, +1 low and hanging) is the 'bust drop' control: it stretches the lower half further.
 */
export function bustFieldAt(fields: RegionFields, i: number, amount: number, drop = 0): number[] {
  const y = fields.ys[i]!;
  const apex = fields.bustApexY;
  const zero = (): number[] => new Array<number>(RADIAL).fill(0);

  if (y >= apex) {
    const room = (fields.bustCeilingY - apex) / (fields.bustTopY - apex); // how far the top may be stretched
    const up = Math.min(1.45, room, Math.max(0.85, 1 + 0.3 * (amount - 1)));
    const taper = Math.min(1, Math.max(0, (amount - 1) / 1.5));
    if (up === 1 && taper === 0) return fields.bust[i]!;
    const end = apex + (fields.bustTopY - apex) * up;
    const w = (y - apex) / (end - apex);
    if (w >= 1) return zero();
    const row = bustAtHeight(fields, apex + (y - apex) / up);
    const ease = 1 - taper * smoothstep((w - 0.45) / 0.55);
    return row.map((v) => v * ease);
  }

  const hang = Math.min(2.6, Math.max(0.5, 1 + 0.5 * (amount - 1) + 0.5 * shapeValue(drop)));
  if (hang === 1) return fields.bust[i]!;
  const end = Math.max(fields.bustFloorY, apex - (apex - fields.bustLowY) * hang);
  if (y <= end) return zero();
  return bustAtHeight(fields, apex - ((apex - y) * (apex - fields.bustLowY)) / (apex - end));
}

// --- solving for an exact girth ---------------------------------------------------------------------------------

/** The ring a frame scale and a region amount make: radii of f * base + amount * field, never below FLOOR of the frame. */
export function composeRing(base: ArrayLike<number>, field: ArrayLike<number>, frame: number, amount: number): number[] {
  const r = new Array<number>(RADIAL);
  for (let k = 0; k < RADIAL; k++) r[k] = Math.max(FLOOR * frame * base[k]!, frame * base[k]! + amount * field[k]!);
  return r;
}

export interface ControlSolution {
  /** Scale of the frame (ribs, back, pelvis) at this ring. */
  frame: number;
  /** The region's amount: a multiple of the sculpt's bust (bust) or cm out of the ring (belly, hip). */
  amount: number;
}

/**
 * The frame scale and region amount that give this ring exactly `target` cm of girth.
 *
 * The region gets `share` of the change first (within its limits); the frame takes up the rest, so the girth is met
 * exactly however far the slider goes. `native` is the amount the unchanged template has (1 for the bust, 0 for the
 * others), so a girth equal to the template's own changes nothing.
 */
export function solveControl(
  base: ArrayLike<number>,
  field: ArrayLike<number>,
  native: number,
  target: number,
  share: number,
  limits: RegionLimits,
): ControlSolution {
  const girth = (frame: number, amount: number): number => ringPerimeter(composeRing(base, field, frame, amount));
  const wanted = girth(1, native) + share * (target - girth(1, native));

  let amount: number;
  if (girth(1, limits.min) >= wanted) amount = limits.min;
  else if (girth(1, limits.max) <= wanted) amount = limits.max;
  else {
    let lo = limits.min;
    let hi = limits.max;
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2;
      if (girth(1, mid) < wanted) lo = mid;
      else hi = mid;
    }
    amount = (lo + hi) / 2;
  }

  let lo = 0.3;
  let hi = 3;
  for (let i = 0; i < 34; i++) {
    const mid = (lo + hi) / 2;
    if (girth(mid, amount) < target) lo = mid;
    else hi = mid;
  }
  return { frame: (lo + hi) / 2, amount };
}
