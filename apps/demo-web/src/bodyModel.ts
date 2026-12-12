/**
 * The mannequin's body, built from measured cross-section profiles of a sculpted base mesh
 * (tools/blender/make_body_template.py) instead of ellipses.
 *
 * A template is a stack of rings. Each ring is the outline of the body at one height, as RADIAL radii around a
 * centre point (x = cx + r cos a, z = cz + r sin a). The sliders never reshape a ring, they only scale it: a ring
 * that carries a measurement (chest, waist, hip, shoulder width, neck, thigh, upper arm) is scaled so that its
 * perimeter (or width) equals the slider value exactly, and the scale is blended smoothly between such rings.
 * Heights are warped so that the template's landmarks land where layoutY() puts them for these body parameters,
 * which is what the garment and the zone colours already rely on.
 *
 * Units: cm. x lateral, y up, z front.
 */
import femaleJson from './bodies/female.json';
import maleJson from './bodies/male.json';
import {
  H,
  SHOULDER_ASPECT,
  armLength,
  ellipseSemiAxes,
  layoutY,
  makeInterpolator,
  type BodyParams,
  type LoftMesh,
} from './bodyGeometry';

export const RADIAL = 64;
const COS = Float64Array.from({ length: RADIAL }, (_, k) => Math.cos((2 * Math.PI * k) / RADIAL));
const SIN = Float64Array.from({ length: RADIAL }, (_, k) => Math.sin((2 * Math.PI * k) / RADIAL));

// --- template data -----------------------------------------------------------------------------------------------

export interface TemplateRing {
  y: number;
  cx: number;
  cz: number;
  r: number[];
}

export interface TemplateArmRing {
  /** Distance from the shoulder joint along the straightened arm, cm. */
  t: number;
  cx: number;
  cz: number;
  r: number[];
}

export type LandmarkName =
  | 'ankle'
  | 'calf'
  | 'knee'
  | 'thigh'
  | 'crotch'
  | 'hip'
  | 'waist'
  | 'underbust'
  | 'chest'
  | 'shoulder'
  | 'neckBase'
  | 'neckTop';

export interface BodyTemplate {
  sex: 'female' | 'male' | 'unspecified';
  radial: number;
  height: number;
  landmarks: Record<LandmarkName, number>;
  torso: { rings: TemplateRing[]; shoulderHalfWidth: number };
  /** The leg runs down to the sole: rings below `footTop` are slices of the foot (heel to toes), above it the leg. */
  leg: { rings: TemplateRing[]; footTop: number };
  /** The arm's rings run on past the wrist (`handT`, the arm length) to the fingertips. */
  arm: {
    pivot: { x: number; y: number; z: number };
    length: number;
    handT: number;
    tStart: number;
    rings: TemplateArmRing[];
  };
  /** Rings from the chin to the crown, plus the ellipsoid that roughly encloses the head. */
  head: { cy: number; ry: number; rx: number; rz: number; cz: number; rings: TemplateRing[] };
}

export const TEMPLATES: Record<'female' | 'male', BodyTemplate> = {
  female: femaleJson as unknown as BodyTemplate,
  male: maleJson as unknown as BodyTemplate,
};

// --- ring helpers ------------------------------------------------------------------------------------------------

/** A ring in final coordinates (cm). */
export interface Ring {
  y: number;
  cx: number;
  cz: number;
  r: number[];
}

/** Perimeter of the ring's polygon, cm: the quantity the girth sliders set. */
export function ringPerimeter(r: ArrayLike<number>): number {
  let sum = 0;
  for (let k = 0; k < RADIAL; k++) {
    const k2 = (k + 1) % RADIAL;
    sum += Math.hypot(r[k]! * COS[k]! - r[k2]! * COS[k2]!, r[k]! * SIN[k]! - r[k2]! * SIN[k2]!);
  }
  return sum;
}

/** Distance between the ring's extreme points in x, cm. */
export function ringWidth(r: ArrayLike<number>): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < RADIAL; k++) {
    const x = r[k]! * COS[k]!;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return hi - lo;
}

/** Outline radius at a given angle (radians, 0 = +x, pi/2 = front), by linear interpolation between samples. */
export function ringRadiusAt(r: ArrayLike<number>, angle: number): number {
  const turns = ((angle / (2 * Math.PI)) % 1 + 1) % 1;
  const f = turns * RADIAL;
  const k = Math.floor(f);
  const a = r[k % RADIAL]!;
  const b = r[(k + 1) % RADIAL]!;
  return a + (b - a) * (f - k);
}

/** The ring at height y, interpolated between neighbours (clamped at the ends). Rings must be sorted by y. */
export function ringAt(rings: readonly Ring[], y: number): Ring {
  const first = rings[0]!;
  const last = rings[rings.length - 1]!;
  if (y <= first.y) return first;
  if (y >= last.y) return last;
  let i = 0;
  while (y > rings[i + 1]!.y) i++;
  const a = rings[i]!;
  const b = rings[i + 1]!;
  const t = (y - a.y) / (b.y - a.y);
  return {
    y,
    cx: a.cx + (b.cx - a.cx) * t,
    cz: a.cz + (b.cz - a.cz) * t,
    r: a.r.map((v, k) => v + (b.r[k]! - v) * t),
  };
}

function mirror(ring: Ring): Ring {
  const r = new Array<number>(RADIAL);
  for (let k = 0; k < RADIAL; k++) r[k] = ring.r[(RADIAL / 2 - k + RADIAL) % RADIAL]!;
  return { y: ring.y, cx: -ring.cx, cz: ring.cz, r };
}

function scaled(ring: { cx: number; cz: number; r: number[] }, y: number, s: number): Ring {
  return { y, cx: ring.cx, cz: ring.cz, r: ring.r.map((v) => v * s) };
}

/** The ring's innermost and outermost x (smallest and largest), cm. */
function lateralEdges(ring: Ring): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < RADIAL; k++) {
    const x = ring.cx + ring.r[k]! * COS[k]!;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return [lo, hi];
}

/** The ring stretched by g in x about its innermost edge (which stays where it is); the outline is resampled. */
function stretchLaterally(ring: Ring, g: number): Ring {
  if (g === 1) return ring;
  const [inner] = lateralEdges(ring);
  const r = new Array<number>(RADIAL);
  for (let k = 0; k < RADIAL; k++) {
    // the point at output angle k came from the point at angle phi: stretching x by g turns phi into k
    const phi = Math.atan2(g * SIN[k]!, COS[k]!);
    r[k] = ringRadiusAt(ring.r, phi) * Math.hypot(g * Math.cos(phi), Math.sin(phi));
  }
  return { y: ring.y, cx: inner + (ring.cx - inner) * g, cz: ring.cz, r };
}

/** The largest scale (at most 1) at which `ring`, scaled about its own centre, lies inside `outer`'s outline. */
function scaleToFitInside(ring: Ring, outer: Ring, clearance: number): number {
  const inside = (s: number): boolean => {
    for (let k = 0; k < RADIAL; k++) {
      const x = ring.cx + ring.r[k]! * s * COS[k]! - outer.cx;
      const z = ring.cz + ring.r[k]! * s * SIN[k]! - outer.cz;
      if (Math.hypot(x, z) > ringRadiusAt(outer.r, Math.atan2(z, x)) - clearance) return false;
    }
    return true;
  };
  if (inside(1)) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inside(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

function nearestIndex(ys: readonly number[], y: number): number {
  let best = 0;
  for (let i = 1; i < ys.length; i++) if (Math.abs(ys[i]! - y) < Math.abs(ys[best]! - y)) best = i;
  return best;
}

// --- body model --------------------------------------------------------------------------------------------------

/** How far the legs are brought together from the sculpt's relaxed stance (0 = as sculpted, 1 = parallel). */
const LEG_CLOSING = 0.6;
/** Gap kept between the inner edges of the two legs, cm (half on each side). */
const LEG_GAP = 0.6;
/** Rings that close the pelvis below its lowest measured ring: [distance below it, scale], cm. */
const CROTCH_DOME: ReadonlyArray<readonly [number, number]> = [
  [0.9, 0.95],
  [1.6, 0.8],
];
/** Share of the thigh's size change that reaches the ankle. */
const ANKLE_FOLLOW = 0.55;
/** Share of the upper arm's size change that reaches the wrist. */
const WRIST_FOLLOW = 0.8;
/** Rings that round off the underside of the jaw: [distance below the lowest head ring (cm at template size), scale]. */
const CHIN_ROUNDING: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.95],
  [1.1, 0.84],
  [1.8, 0.68],
  [2.6, 0.52],
];
/** Rings that round off the fingertips: [distance below the last hand ring (cm at template size), scale]. */
const HAND_TIP: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.86],
  [1, 0.62],
  [1.4, 0.3],
];
/** How far inside the pelvis' outline the top of each leg is kept, cm. */
const PLUG_CLEARANCE = 0.2;
/** Height over which the top of a leg flares out to the pelvis' outline, cm, and the most it may widen. */
const LEG_FLARE = 3.5;
const MIN_LEG_FLARE = 0.8;
const MAX_LEG_FLARE = 1.3;
/** Template height above the foot's top over which the leg's scale takes over from the foot's, cm. */
const FOOT_FADE = 6;
/** Distance along the hand over which its scale moves from the wrist's to the body's, cm. */
const HAND_FADE = 4;
/** Height above the chin over which the head's scale moves from the neck's to the body's, cm. */
const HEAD_NECK_FADE = 5;
/** Upper-arm girth as a share of the chest girth (the old ellipse model used 0.27 to 0.31). */
const UPPER_ARM_OF_CHEST = 0.29;
/** Neck-base girth as a share of the chest girth (same value as the old model; the garment's neckline uses it). */
const NECK_OF_CHEST = 0.44;

export interface BodyModel {
  template: BodyTemplate;
  /** Torso, neck included, sorted by y. */
  torso: Ring[];
  /** Left leg (x > 0) and its mirror, sorted by y. */
  legL: Ring[];
  legR: Ring[];
  /** Arms in their own frame: y = 0 at the shoulder pivot, negative downwards, straight; sorted by y. */
  armL: Ring[];
  armR: Ring[];
  /** Shoulder pivot of the left arm (the right one is mirrored in x). */
  pivot: { x: number; y: number; z: number };
  /** Half of the shoulder ring's width, cm. */
  shoulderHalfWidth: number;
  /** The head from the chin up, in final coordinates (cm); the ellipsoid fields roughly enclose it. */
  head: { cy: number; cz: number; rx: number; ry: number; rz: number; rings: Ring[] };
  /** Height scale applied to parts that are not driven by a measurement (head size, hands, feet). */
  scale: number;
  /** Where the legs part (the template's crotch landmark, moved by layoutY). */
  crotchY: number;
}

function defaultShoulderWidth(p: BodyParams): number {
  return 2 * ellipseSemiAxes(p.chest * 1.02 + 4, SHOULDER_ASPECT).a;
}

type Keys = ReadonlyArray<readonly [number, number]>;

function piecewiseLinear(keys: Keys, endSlope: number): (y: number) => number {
  return (y) => {
    const first = keys[0]!;
    if (y <= first[0]) {
      const second = keys[1]!;
      return first[1] + ((y - first[0]) * (second[1] - first[1])) / (second[0] - first[0]);
    }
    const last = keys[keys.length - 1]!;
    if (y >= last[0]) return last[1] + (y - last[0]) * endSlope;
    let i = 0;
    while (y > keys[i + 1]![0]) i++;
    const a = keys[i]!;
    const b = keys[i + 1]!;
    return a[1] + ((y - a[0]) * (b[1] - a[1])) / (b[0] - a[0]);
  };
}

const LANDMARK_ORDER: readonly LandmarkName[] = [
  'ankle',
  'calf',
  'knee',
  'thigh',
  'crotch',
  'hip',
  'waist',
  'underbust',
  'chest',
  'shoulder',
  'neckBase',
  'neckTop',
];

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/**
 * A template between two others (t = 0 is a, t = 1 is b). Rings are matched by anatomy, not by height: each ring
 * of a is paired with the ring of b at the same place between the same two landmarks, so a hip meets a hip.
 * Blending the templates, rather than the finished bodies, keeps every slider exact: the sliders are applied
 * to the blend like to any other template.
 */
export function blendTemplates(a: BodyTemplate, b: BodyTemplate, t: number): BodyTemplate {
  // height -> position along the landmark ladder (the floor is 0, the ankle 1, ... the top of the neck 12), and back
  const ladder = (tpl: BodyTemplate): Array<[number, number]> => [[0, 0], ...LANDMARK_ORDER.map((k, i): [number, number] => [tpl.landmarks[k], i + 1])];
  const toU = (tpl: BodyTemplate): ((y: number) => number) => piecewiseLinear(ladder(tpl), 1 / (tpl.landmarks.neckTop - tpl.landmarks.neckBase));
  const fromU = (tpl: BodyTemplate): ((u: number) => number) =>
    piecewiseLinear(
      ladder(tpl).map(([y, u]): [number, number] => [u, y]),
      tpl.landmarks.neckTop - tpl.landmarks.neckBase,
    );
  const uA = toU(a);
  const yB = fromU(b);

  const blendRing = (ring: TemplateRing, other: readonly Ring[], otherY: number): TemplateRing => {
    const o = ringAt(other, otherY);
    return {
      y: lerp(ring.y, otherY, t),
      cx: lerp(ring.cx, o.cx, t),
      cz: lerp(ring.cz, o.cz, t),
      r: ring.r.map((v, k) => lerp(v, o.r[k]!, t)),
    };
  };
  const blendRings = (rings: readonly TemplateRing[], other: readonly TemplateRing[]): TemplateRing[] =>
    rings.map((ring) => blendRing(ring, other, yB(uA(ring.y))));

  const armLengthRatio = b.arm.length / a.arm.length;
  const armOf = (rings: readonly TemplateArmRing[]): Ring[] => rings.map((r) => ({ y: r.t, cx: r.cx, cz: r.cz, r: r.r }));
  const bArm = armOf(b.arm.rings);
  const arm = a.arm.rings.map((ring): TemplateArmRing => {
    const mixed = blendRing({ y: ring.t, cx: ring.cx, cz: ring.cz, r: ring.r }, bArm, ring.t * armLengthRatio);
    return { t: mixed.y, cx: mixed.cx, cz: mixed.cz, r: mixed.r };
  });

  // head rings are matched from chin to crown
  const headSpan = (rings: readonly TemplateRing[]): [number, number] => [rings[0]!.y, rings[rings.length - 1]!.y];
  const [aLo, aHi] = headSpan(a.head.rings);
  const [bLo, bHi] = headSpan(b.head.rings);
  const bHead = b.head.rings;
  const headRings = a.head.rings.map((ring) => blendRing(ring, bHead, bLo + ((ring.y - aLo) / (aHi - aLo)) * (bHi - bLo)));

  const landmarks = {} as Record<LandmarkName, number>;
  for (const k of LANDMARK_ORDER) landmarks[k] = lerp(a.landmarks[k], b.landmarks[k], t);

  return {
    sex: 'unspecified',
    radial: a.radial,
    height: lerp(a.height, b.height, t),
    landmarks,
    torso: {
      rings: blendRings(a.torso.rings, b.torso.rings),
      shoulderHalfWidth: lerp(a.torso.shoulderHalfWidth, b.torso.shoulderHalfWidth, t),
    },
    leg: { rings: blendRings(a.leg.rings, b.leg.rings), footTop: lerp(a.leg.footTop, yB(uA(a.leg.footTop)), t) },
    arm: {
      pivot: {
        x: lerp(a.arm.pivot.x, b.arm.pivot.x, t),
        y: lerp(a.arm.pivot.y, b.arm.pivot.y, t),
        z: lerp(a.arm.pivot.z, b.arm.pivot.z, t),
      },
      length: lerp(a.arm.length, b.arm.length, t),
      handT: lerp(a.arm.handT, b.arm.handT, t),
      tStart: lerp(a.arm.tStart, b.arm.tStart, t),
      rings: arm,
    },
    head: {
      cy: lerp(a.head.cy, b.head.cy, t),
      ry: lerp(a.head.ry, b.head.ry, t),
      rx: lerp(a.head.rx, b.head.rx, t),
      rz: lerp(a.head.rz, b.head.rz, t),
      cz: lerp(a.head.cz, b.head.cz, t),
      rings: headRings,
    },
  };
}

let unisex: BodyTemplate | undefined;

/** Which template a body takes: the woman's, the man's, or (no sex given) halfway between. */
export function templateFor(p: BodyParams): BodyTemplate {
  if (p.sex === 'male') return TEMPLATES.male;
  if (p.sex === 'female') return TEMPLATES.female;
  unisex ??= blendTemplates(TEMPLATES.female, TEMPLATES.male, 0.5);
  return unisex;
}

/** Template height -> body height: the template's landmarks go where layoutY() puts them. */
export function heightMap(p: BodyParams, t: BodyTemplate): (y: number) => number {
  const lm = t.landmarks;
  const keys: Keys = [
    [0, 0],
    [lm.ankle, layoutY(p, H.ankle)],
    [lm.calf, layoutY(p, H.calf)],
    [lm.knee, layoutY(p, H.knee)],
    [lm.thigh, layoutY(p, H.thigh)],
    [lm.crotch, layoutY(p, H.crotch)],
    [lm.hip, layoutY(p, H.hip)],
    [lm.waist, layoutY(p, H.waist)],
    [lm.underbust, layoutY(p, H.underbust)],
    [lm.chest, layoutY(p, H.chest)],
    [lm.shoulder, layoutY(p, H.shoulder)],
    [lm.neckBase, layoutY(p, H.neckBase)],
    [lm.neckTop, layoutY(p, H.neckTop)],
  ];
  return piecewiseLinear(keys, p.heightCm / t.height);
}

export function buildBodyModel(p: BodyParams): BodyModel {
  const t = templateFor(p);
  const lm = t.landmarks;
  const warp = heightMap(p, t);

  // ---- torso: scale each ring so the measured rings hit their slider values exactly
  const tr = t.torso.rings;
  const ys = tr.map((r) => r.y);
  const controls: Array<{ y: number; scale: number }> = [];
  const control = (landmark: number, measured: (r: number[]) => number, target: number): void => {
    const ring = tr[nearestIndex(ys, landmark)]!;
    controls.push({ y: ring.y, scale: target / measured(ring.r) });
  };
  control(lm.hip, ringPerimeter, p.hip);
  control(lm.waist, ringPerimeter, p.waist);
  control(lm.chest, ringPerimeter, p.chest);
  control(lm.shoulder, ringWidth, p.shoulder ?? defaultShoulderWidth(p));
  control(lm.neckBase, ringPerimeter, p.chest * NECK_OF_CHEST);
  const torsoScale = makeInterpolator(
    controls.map((c) => c.y),
    controls.map((c) => c.scale),
  );
  const torso = tr.map((ring) => scaled(ring, warp(ring.y), torsoScale(ring.y)));
  const pelvisScale = torsoScale(tr[0]!.y);
  // the pelvis closes below into a rounded crotch that fills the gap between the thighs
  const pelvisBottom = torso[0]!;
  for (const [dy, s] of CROTCH_DOME) torso.unshift(scaled(tr[0]!, pelvisBottom.y - dy, pelvisScale * s));
  torso.sort((a, b) => a.y - b.y);

  // ---- legs: the thigh sets the scale, the ankle follows part of the way, and the top joins the pelvis smoothly
  const k = p.heightCm / t.height;
  const lr = t.leg.rings;
  const footTop = t.leg.footTop;
  const topRing = lr[lr.length - 1]!;
  const thighRing = lr[nearestIndex(lr.map((r) => r.y), lm.thigh)]!;
  const thighScale = p.thigh / ringPerimeter(thighRing.r);
  const ankleScale = 1 + (thighScale - 1) * ANKLE_FOLLOW;
  const legScale = makeInterpolator(
    [footTop, lm.calf, thighRing.y, lr[lr.length - 1]!.y],
    [ankleScale, thighScale, thighScale, (thighScale + pelvisScale) / 2],
  );
  const legL: Ring[] = lr.map((ring) => {
    // the foot follows the body's height, not the thigh slider; the ankle blends between the two
    const foot = Math.min(1, Math.max(0, 1 - (ring.y - footTop) / FOOT_FADE));
    const leg = ring.y <= footTop ? ankleScale : legScale(ring.y);
    const s = leg + (k - leg) * foot;
    // the legs swing in about the hip: the top stays where the sculpt has it, the feet come closer together
    const closed = topRing.cx + (ring.cx - topRing.cx) * (1 - LEG_CLOSING);
    const out = scaled(ring, warp(ring.y), s);
    out.cz = ring.cz * (1 + (k - 1) * foot);
    out.cx = closed * pelvisScale;
    // never let the legs touch: keep the inner edge of each ring clear of the midline
    let innerEdge = Infinity;
    for (let k = 0; k < RADIAL; k++) innerEdge = Math.min(innerEdge, out.cx + out.r[k]! * COS[k]!);
    if (innerEdge < LEG_GAP / 2) out.cx += LEG_GAP / 2 - innerEdge;
    return out;
  });
  // the top of each leg flares outwards (the inner edge stays put) until its outer edge meets the pelvis' outline,
  // so the hip flows into the thigh instead of stepping in under the pelvis
  const topY = legL[legL.length - 1]!.y;
  const flareFrom = Math.max(topY - LEG_FLARE, layoutY(p, H.thigh) + 0.5);
  const pelvisEdge = lateralEdges(pelvisBottom)[1] - PLUG_CLEARANCE;
  const [topInner, topOuter] = lateralEdges(legL[legL.length - 1]!);
  const flareTop = Math.min(MAX_LEG_FLARE, Math.max(MIN_LEG_FLARE, (pelvisEdge - topInner) / (topOuter - topInner)));
  for (let i = 0; i < legL.length; i++) {
    const ring = legL[i]!;
    if (ring.y <= flareFrom) continue;
    const u = Math.min(1, (ring.y - flareFrom) / (topY - flareFrom));
    legL[i] = stretchLaterally(ring, 1 + (flareTop - 1) * u * u * (3 - 2 * u));
  }
  const legTop = legL[legL.length - 1]!;
  // continue the legs up into the pelvis; the sole rests on the floor
  // (each plug ring is also kept inside the pelvis, so no flat top of a leg shows through the hip)
  const plugUp: Array<[number, number]> = [[1.4, 1], [3, 0.97], [6, 0.86], [10, 0.62]];
  for (const [dy, s] of plugUp) {
    const plug = scaled(legTop, legTop.y + dy, s);
    const fit = scaleToFitInside(plug, ringAt(torso, plug.y), PLUG_CLEARANCE);
    legL.push(fit < 1 ? scaled(plug, plug.y, fit) : plug);
  }
  legL[0]!.y = 0;
  const legR = legL.map(mirror);

  // ---- arms: straight, hanging from the pivot; the upper arm sets the scale, the wrist follows part of the way
  const ar = t.arm.rings;
  const upperIndex = nearestIndex(ar.map((r) => r.t), 0.28 * t.arm.length);
  const upper = ar[upperIndex]!;
  const armScaleAtUpper = (UPPER_ARM_OF_CHEST * p.chest) / ringPerimeter(upper.r);
  const armWeight = makeInterpolator([0, 0.5 * t.arm.length, t.arm.length], [1, 1, WRIST_FOLLOW]);
  const lengthScale = armLength(p) / t.arm.handT;
  const wristScale = 1 + (armScaleAtUpper - 1) * WRIST_FOLLOW;
  const armL: Ring[] = ar.map((ring) => {
    if (ring.t <= t.arm.handT) return scaled(ring, -ring.t * lengthScale, 1 + (armScaleAtUpper - 1) * armWeight(ring.t));
    // the hand follows the body's height; it blends from the wrist's scale to that over its first few centimetres
    const along = ring.t - t.arm.handT;
    const w = Math.min(1, along / HAND_FADE);
    const s = wristScale + (k - wristScale) * w * w * (3 - 2 * w);
    return scaled(ring, -(armLength(p) + along * k), s);
  });
  // the fingers end rounded, not in a flat cut
  const fingertip = armL[armL.length - 1]!;
  for (const [dy, s] of HAND_TIP) armL.push(scaled(fingertip, fingertip.y - dy * k, s));
  const armTop = armL[0]!;
  // the top of the arm is a rounded cap (the deltoid) that rises above the pivot to the shoulder's top, so the
  // shoulder's outline runs on into the arm without a corner
  const armPlug: Array<[number, number]> = [[1.5, 0.97], [3.2, 0.93], [5, 0.86], [6.4, 0.74], [7.4, 0.58], [8, 0.4]];
  for (const [dy, s] of armPlug) armL.unshift(scaled(armTop, armTop.y + dy, s));
  armL.reverse(); // ascending y: the wrist first
  const armR = armL.map(mirror);

  // ---- shoulder pivot: just inside the shoulder ring's edge, like the sculpt's joint is inside its cut
  const halfWidth = ringWidth(ringAt(torso, warp(lm.shoulder)).r) / 2;
  const inset = t.torso.shoulderHalfWidth - t.arm.pivot.x;
  const pivot = { x: halfWidth - inset, y: warp(t.arm.pivot.y), z: t.arm.pivot.z };

  const headBase = warp(lm.neckTop);
  // the head's own size follows the body's height; its lowest rings (neck and jaw together) follow the neck's scale
  const neckScale = torsoScale(tr[tr.length - 1]!.y);
  const headLo = t.head.rings[0]!.y;
  const head = {
    cy: headBase + (t.head.cy - lm.neckTop) * k,
    cz: t.head.cz * k,
    rx: t.head.rx * k,
    ry: t.head.ry * k,
    rz: t.head.rz * k,
    rings: t.head.rings.map((ring): Ring => {
      const w = Math.min(1, (ring.y - headLo) / HEAD_NECK_FADE);
      const s = neckScale + (k - neckScale) * w * w * (3 - 2 * w);
      return scaled(ring, headBase + (ring.y - lm.neckTop) * k, s);
    }),
  };
  // under the chin the head rounds off towards the neck instead of ending in a flat cut
  const chin = head.rings[0]!;
  for (const [dy, s] of CHIN_ROUNDING) head.rings.unshift(scaled(chin, chin.y - dy * k, s));

  return {
    template: t,
    torso,
    legL,
    legR,
    armL,
    armR,
    pivot,
    shoulderHalfWidth: halfWidth,
    head,
    scale: k,
    crotchY: warp(lm.crotch),
  };
}

// --- the outline a garment must stay outside of ------------------------------------------------------------------

type Point = readonly [number, number];

/** Convex hull (Andrew's monotone chain), counter-clockwise. */
function convexHull(points: Point[]): Point[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Point[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function ringPoints(ring: Ring): Point[] {
  return Array.from({ length: RADIAL }, (_, k): Point => [ring.cx + ring.r[k]! * COS[k]!, ring.cz + ring.r[k]! * SIN[k]!]);
}

/**
 * The surface a garment has to stay outside of at height y, as radii from the torso's centre: the convex hull of
 * the torso's cross-section, and of both legs as well below the crotch (cloth bridges the gap between the thighs
 * and does not sink into the hollows of the waist and the spine).
 */
export function bodyOutline(model: BodyModel, y: number): Ring {
  const torso = ringAt(model.torso, y);
  const points = ringPoints(torso);
  if (y < model.crotchY + 2) {
    points.push(...ringPoints(ringAt(model.legL, y)), ...ringPoints(ringAt(model.legR, y)));
  }
  const hull = convexHull(points);
  const r = new Array<number>(RADIAL);
  for (let k = 0; k < RADIAL; k++) {
    const dx = COS[k]!;
    const dz = SIN[k]!;
    let best = 0;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i]!;
      const b = hull[(i + 1) % hull.length]!;
      const ex = b[0] - a[0];
      const ez = b[1] - a[1];
      const denom = dx * ez - dz * ex;
      if (Math.abs(denom) < 1e-12) continue;
      const ax = a[0] - torso.cx;
      const az = a[1] - torso.cz;
      const t = (ax * ez - az * ex) / denom;
      const u = (ax * dz - az * dx) / denom;
      if (t > best && u >= -1e-9 && u <= 1 + 1e-9) best = t;
    }
    r[k] = best > 0 ? best : torso.r[k]!;
  }
  return { y, cx: torso.cx, cz: torso.cz, r };
}

// --- ring stack -> triangle mesh ---------------------------------------------------------------------------------

/** Same layout and winding as bodyGeometry.buildLoft, so everything that reads a LoftMesh works on it. */
export function profileLoft(rings: readonly Ring[]): LoftMesh {
  const n = RADIAL;
  const count = rings.length;
  const vertexCount = count * n + 2;
  const positions = new Float32Array(vertexCount * 3);
  const ys = new Float32Array(vertexCount);

  rings.forEach((ring, i) => {
    for (let k = 0; k < n; k++) {
      const v = i * n + k;
      positions[v * 3] = ring.cx + ring.r[k]! * COS[k]!;
      positions[v * 3 + 1] = ring.y;
      positions[v * 3 + 2] = ring.cz + ring.r[k]! * SIN[k]!;
      ys[v] = ring.y;
    }
  });

  const bottomCentre = count * n;
  const topCentre = bottomCentre + 1;
  const bottom = rings[0]!;
  const top = rings[count - 1]!;
  positions.set([bottom.cx, bottom.y, bottom.cz], bottomCentre * 3);
  positions.set([top.cx, top.y, top.cz], topCentre * 3);
  ys[bottomCentre] = bottom.y;
  ys[topCentre] = top.y;

  const indices: number[] = [];
  for (let r = 0; r < count - 1; r++) {
    for (let k = 0; k < n; k++) {
      const k2 = (k + 1) % n;
      const a0 = r * n + k;
      const a1 = r * n + k2;
      const b0 = (r + 1) * n + k;
      const b1 = (r + 1) * n + k2;
      indices.push(a0, b0, a1, a1, b0, b1);
    }
  }
  for (let k = 0; k < n; k++) {
    const k2 = (k + 1) % n;
    indices.push(bottomCentre, k, k2);
    indices.push(topCentre, (count - 1) * n + k2, (count - 1) * n + k);
  }
  return { positions, indices: Uint32Array.from(indices), ys, radial: n };
}
