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

import { COS, RADIAL, SIN, ringPerimeter, ringRadiusAt, ringWidth } from './ringMath';
import { recedeFace, smoothHeadRings } from './headSmooth';
import { smoothTorsoJoins } from './torsoSmooth';
import { bustFieldAt, bustShareOf, composeRing, regionFields, regionKernels, regionSetupFor, solveControl } from './bodyRegions';

// the ring maths lives in ringMath.ts (the regional morphs need it too); everything else imports it from here
export { RADIAL, ringPerimeter, ringRadiusAt, ringWidth };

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

/**
 * The sculpted template with a smooth, featureless face that sticks out little (a mannequin's head), see headSmooth.ts,
 * and without the line round the chest where the torso's two slicings meet, see torsoSmooth.ts.
 */
function smoothed(template: BodyTemplate): BodyTemplate {
  const lm = template.landmarks;
  return {
    ...template,
    torso: { ...template.torso, rings: smoothTorsoJoins(template.torso.rings, lm.chest, lm.shoulder) },
    head: { ...template.head, rings: recedeFace(smoothHeadRings(template.head.rings)) },
  };
}

export const TEMPLATES: Record<'female' | 'male', BodyTemplate> = {
  female: smoothed(femaleJson as unknown as BodyTemplate),
  male: smoothed(maleJson as unknown as BodyTemplate),
};

// --- ring helpers ------------------------------------------------------------------------------------------------

/** A ring in final coordinates (cm). */
export interface Ring {
  y: number;
  cx: number;
  cz: number;
  r: number[];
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

/**
 * The radii (from `leg`'s own centre) of the part of the `pelvis` outline that belongs to this leg, `clearance` cm inside
 * it: each ray from the leg's centre runs to the pelvis' outline, or, on the side facing the other leg, to the plane
 * x = innerX (the leg's inner edge), whichever comes first. A leg whose centre is not inside the pelvis keeps its radii.
 */
function pelvisHalf(leg: Ring, pelvis: Ring, innerX: number, clearance: number): number[] {
  const inside = (t: number, k: number): boolean => {
    const x = leg.cx + t * COS[k]! - pelvis.cx;
    const z = leg.cz + t * SIN[k]! - pelvis.cz;
    return Math.hypot(x, z) <= ringRadiusAt(pelvis.r, Math.atan2(z, x)) - clearance;
  };
  return leg.r.map((own, k) => {
    if (!inside(0, k)) return own;
    let lo = 0;
    let hi = 60;
    for (let i = 0; i < 26; i++) {
      const mid = (lo + hi) / 2;
      if (inside(mid, k)) lo = mid;
      else hi = mid;
    }
    const towardsMidline = COS[k]! < -1e-9 ? (leg.cx - innerX) / -COS[k]! : Infinity;
    return Math.min(lo, towardsMidline);
  });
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
/** How far from the midline, past the gap between the legs, the crotch dome fades out into the pelvis' own outline, cm. */
const CROTCH_SPAN = 2.5;
/** The dome continues the outline's slope measured over this many cm above the pelvis' lowest ring, by at most DOME_REACH cm. */
const DOME_SLOPE_SPAN = 3;
const DOME_REACH = 0.8;
/** The most the pelvis' outline is carried on below its rim for the legs to follow, cm. */
const LEG_REACH = 1.2;
/** Height above the pelvis' rim over which a leg sinks from its outline to PLUG_CLEARANCE inside it, cm. */
const DOME_SINK_SPAN = 1;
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
/** Where the arm's shoulder cap starts leaning in towards the torso (cm above the arm's top ring), and how far it leans, cm. */
const CAP_LEAN_FROM = 3.5;
const CAP_LEAN = 1;
/** Height over which the top of a leg moves to the pelvis' outline, cm. */
const LEG_BLEND = 6;
/** How far down from where the leg's top starts to follow the pelvis the thigh's widest outline is looked for, cm. */
const THIGH_SEARCH = 3;
/** How much narrower than the thigh the pelvis' rim may stay (see where it is used), cm. */
const THIGH_SLACK = 0.5;
/** Height above the rim over which the lift of the pelvis' sides fades out, and the same below the hip ring, cm. */
const THIGH_REACH = 6;
const THIGH_FADE = 3;
/** How much wider than allowed the thigh is when the pelvis' sides no longer narrow below its rim at all, cm. */
const SIDES_KEPT_AT = 1;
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
  /** Height of the last ring of each leg that is its own surface; the rings above it are plugs sunk inside the pelvis. */
  legSeamY: number;
  /**
   * What each girth slider did to the torso (see bodyRegions.ts): the region's amount (the bust as a multiple of the
   * sculpt's own, the belly and the hips in cm out of the ring) and the scale of the frame (ribs, back, pelvis) there.
   */
  morph: {
    bust: { amount: number; frame: number };
    belly: { amount: number; frame: number };
    hip: { amount: number; frame: number };
    /** The chest girth the build follows: the chest with the sculpt's own bust on the current frame, cm. */
    chestFrame: number;
    /** The girths the look-only parts have (the sizes given, or what the build gives them), cm. */
    parts: { upperArm: number; neck: number; calf: number };
  };  /**
   * Height of a layout fraction (bodyGeometry's H) on this body, for a body cut from a sculpted mesh whose landmarks
   * are where they are (meshModel.ts). Absent: the ring layout's layoutY.
   */
  level?: (f: number) => number;
  /** Shoulder joint to wrist, cm, for a body cut from a mesh. Absent: bodyGeometry's armLength. */
  armLength?: number;
}

/** The height of a layout fraction on this body: the mesh's landmarks if it has them, the ring layout if not. */
export function levelY(p: BodyParams, model: BodyModel, f: number): number {
  return model.level ? model.level(f) : layoutY(p, f);
}

/** Shoulder pivot to wrist on this body, cm. */
export function armLengthOf(p: BodyParams, model: BodyModel): number {
  return model.armLength ?? armLength(p);
}

function defaultShoulderWidth(chest: number): number {
  return 2 * ellipseSemiAxes(chest * 1.02 + 4, SHOULDER_ASPECT).a;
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

  // ---- torso: the bust, the belly and the hips each take their share of a change in their girth (see bodyRegions.ts),
  // the ribs, the back and the pelvis a small one, and each measured ring still hits its slider value exactly
  const tr = t.torso.rings;
  const ys = tr.map((r) => r.y);
  const fields = regionFields(t);
  const kernels = regionKernels(t, fields.ys, p.shape);
  const setup = regionSetupFor(t.sex);
  const iHip = nearestIndex(ys, lm.hip);
  const iWaist = nearestIndex(ys, lm.waist);
  const iChest = nearestIndex(ys, lm.chest);
  const bustShare = bustShareOf(setup, p.shape?.bustFullness);
  const bust = solveControl(fields.flat[iChest]!, fields.bust[iChest]!, 1, p.chest, bustShare, setup.limits.bust);
  const belly = solveControl(fields.flat[iWaist]!, kernels.belly[iWaist]!, 0, p.waist, setup.share.belly, setup.limits.belly);
  const hips = solveControl(fields.flat[iHip]!, kernels.hip[iHip]!, 0, p.hip, setup.share.hip, setup.limits.hip);
  // the girth of the chest with the sculpt's own bust on this frame: what the arms and the neck follow, so that a
  // bigger bust does not make them thicker
  const chestFrame = ringPerimeter(composeRing(fields.flat[iChest]!, fields.bust[iChest]!, bust.frame, 1));

  const controls: Array<{ y: number; scale: number }> = [
    { y: ys[iHip]!, scale: hips.frame },
    { y: ys[iWaist]!, scale: belly.frame },
    { y: ys[iChest]!, scale: bust.frame },
  ];
  const control = (landmark: number, measured: (r: number[]) => number, target: number): void => {
    const ring = tr[nearestIndex(ys, landmark)]!;
    controls.push({ y: ring.y, scale: target / measured(ring.r) });
  };
  control(lm.shoulder, ringWidth, p.shoulder ?? defaultShoulderWidth(chestFrame));
  const neckGirth = p.parts?.neck ?? chestFrame * NECK_OF_CHEST;
  control(lm.neckBase, ringPerimeter, neckGirth);
  controls.sort((a, b) => a.y - b.y);
  const torsoScale = makeInterpolator(
    controls.map((c) => c.y),
    controls.map((c) => c.scale),
  );
  const torso = tr.map((ring, i): Ring => {
    const f = torsoScale(ring.y);
    const flat = fields.flat[i]!;
    const bustField = bustFieldAt(fields, i, bust.amount, p.shape?.bustDrop);
    const bellyField = kernels.belly[i]!;
    const hipField = kernels.hip[i]!;
    const r = new Array<number>(RADIAL);
    for (let k = 0; k < RADIAL; k++) {
      const frame = f * flat[k]!;
      r[k] = Math.max(0.3 * frame, frame + bust.amount * bustField[k]! + belly.amount * bellyField[k]! + hips.amount * hipField[k]!);
    }
    return { y: warp(ring.y), cx: ring.cx, cz: ring.cz, r };
  });
  // how wide the pelvis has become, which is what the legs' spacing follows
  const pelvisScale = ringWidth(torso[0]!.r) / ringWidth(tr[0]!.r);
  let pelvisBottom = torso[0]!;

  // ---- legs: the thigh sets the scale, the ankle follows part of the way, and the top joins the pelvis smoothly
  const k = p.heightCm / t.height;
  const lr = t.leg.rings;
  const footTop = t.leg.footTop;
  const topRing = lr[lr.length - 1]!;
  const thighRing = lr[nearestIndex(lr.map((r) => r.y), lm.thigh)]!;
  const thighScale = p.thigh / ringPerimeter(thighRing.r);
  const ankleScale = 1 + (thighScale - 1) * ANKLE_FOLLOW;
  // the calf follows the thigh unless it has a size of its own
  const calfRing = lr[nearestIndex(lr.map((r) => r.y), lm.calf)]!;
  const calfScale = p.parts?.calf !== undefined ? p.parts.calf / ringPerimeter(calfRing.r) : thighScale;
  const legScale = makeInterpolator(
    [footTop, calfRing.y, thighRing.y, lr[lr.length - 1]!.y],
    [ankleScale, calfScale, thighScale, (thighScale + pelvisScale) / 2],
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
  // A thigh that is wider than the pelvis is at its rim (a full thigh under a hip that tapers fast) would leave a groove under
  // the hip: the outline runs in to the rim, where the leg is made to match the pelvis, and out again to the thigh. So the
  // pelvis' sides are lifted at the rim until the thigh is at most THIGH_SLACK wider (a groove that shallow is not seen, and
  // the sculpt's own bodies have one), and the lift fades out upwards over THIGH_REACH cm, and over the last THIGH_FADE cm
  // below the hip ring, which carries the girth and is left alone. "The thigh" is the leg just below where its top starts
  // to follow the pelvis (the rings above that are about to be matched to the pelvis, whatever width they have).
  const blendStart = Math.max(legL[legL.length - 1]!.y - LEG_BLEND, layoutY(p, H.thigh) + 1);
  let thighEdge = -Infinity;
  for (const leg of legL) {
    if (leg.y <= blendStart && leg.y >= blendStart - THIGH_SEARCH) thighEdge = Math.max(thighEdge, lateralEdges(leg)[1]);
  }
  const need = thighEdge - THIGH_SLACK - lateralEdges(pelvisBottom)[1];
  if (need > 0) {
    const hipRingY = torso[iHip]!.y;
    for (let i = 0; i < iHip; i++) {
      const ring = torso[i]!;
      const up = Math.min(1, (ring.y - pelvisBottom.y) / THIGH_REACH);
      const near = Math.min(1, Math.max(0, (hipRingY - ring.y) / THIGH_FADE));
      const lift = need * (1 - up * up * (3 - 2 * up)) * near * near * (3 - 2 * near);
      if (lift > 0) torso[i] = { ...ring, r: ring.r.map((v, k) => v + lift * Math.abs(COS[k]!) ** 3) };
    }
    pelvisBottom = torso[0]!;
  }
  // The pelvis closes below into a rounded crotch that fills the gap between the thighs. Its rings go on down the way the
  // pelvis' outline is heading (so the hip and the groin keep their slope to the rim, and no vertical band shows there),
  // and only the middle closes in: from CROTCH_SPAN cm out of the midline the dome keeps the pelvis' outline, which the
  // thighs carry on.
  const above = ringAt(torso, pelvisBottom.y + DOME_SLOPE_SPAN);
  // (a pelvis that flares upwards narrows below its rim; where the thighs are wider than the pelvis it does not at the
  // sides, or the thighs would stick out from under it: `sidesKept` is how much of that narrowing is taken off there)
  const sidesKept = Math.min(1, Math.max(0, need / SIDES_KEPT_AT));
  for (const [dy, s] of CROTCH_DOME) {
    const down = dy / DOME_SLOPE_SPAN;
    const grow = (v: number, vAbove: number, lo: number, side = 0): number => {
      const d = Math.max(-DOME_REACH, Math.min(DOME_REACH, (v - vAbove) * down));
      return Math.max(lo, v + (d < 0 ? d * (1 - side * sidesKept) : d));
    };
    const dome: Ring = {
      y: pelvisBottom.y - dy,
      cx: pelvisBottom.cx,
      cz: grow(pelvisBottom.cz, above.cz, -Infinity),
      r: pelvisBottom.r.map((v, k) => grow(v, above.r[k]!, 0.3 * v, Math.abs(COS[k]!) ** 3)),
    };
    dome.r = dome.r.map((v, k) => {
      const away = Math.min(1, Math.max(0, (Math.abs(pelvisBottom.cx + pelvisBottom.r[k]! * COS[k]!) - LEG_GAP) / CROTCH_SPAN));
      return v * (s + (1 - s) * away * away * (3 - 2 * away));
    });
    torso.unshift(dome);
  }
  torso.sort((a, b) => a.y - b.y);
  const rimY = torso[0]!.y;

  // The top of each leg runs on into the pelvis: over its last LEG_BLEND cm its outline moves to the pelvis' own (the half
  // of it that belongs to this leg), so the surface of the hip carries on into the thigh and the two meet along a line
  // where they are one surface, not at a step or a crease. The inner edge stays put. Level with the pelvis' rim the leg
  // is exactly on its outline; above that it sinks PLUG_CLEARANCE inside it, so neither surface flickers through the other.
  // Below the rim the pelvis' outline goes on the way it was heading (the belly's curve into the thigh, say), fading out
  // over LEG_BLEND cm, so that the leg runs on from the torso's slope and the two do not meet at a kink.
  const rimRing = torso[0]!;
  const aboveRim = ringAt(torso, rimY + DOME_SLOPE_SPAN);
  const pelvisBelow = (y: number): Ring => {
    const d = rimY - y;
    if (d <= 0) return ringAt(torso, y);
    const f = Math.min(1, d / LEG_BLEND);
    const along = (d * (1 - f * f * (3 - 2 * f))) / DOME_SLOPE_SPAN;
    const go = (v: number, vAbove: number, side = 0): number => {
      const d = Math.max(-LEG_REACH, Math.min(LEG_REACH, (v - vAbove) * along));
      return v + (d < 0 ? d * (1 - side * sidesKept) : d); // not narrower at the sides, as with the dome
    };
    return { y, cx: rimRing.cx, cz: go(rimRing.cz, aboveRim.cz), r: rimRing.r.map((v, k) => Math.max(0.3 * v, go(v, aboveRim.r[k]!, Math.abs(COS[k]!) ** 3))) };
  };
  const topY = legL[legL.length - 1]!.y;
  const blendFrom = Math.max(topY - LEG_BLEND, layoutY(p, H.thigh) + 1);
  for (let i = 0; i < legL.length; i++) {
    const ring = legL[i]!;
    if (ring.y <= blendFrom) continue;
    const u = Math.min(1, (ring.y - blendFrom) / (topY - blendFrom));
    const w = u * u * (3 - 2 * u);
    const sink = Math.min(1, Math.max(0, (ring.y - rimY) / DOME_SINK_SPAN));
    const target = pelvisHalf(ring, pelvisBelow(ring.y), lateralEdges(ring)[0], PLUG_CLEARANCE * sink * sink * (3 - 2 * sink));
    legL[i] = { ...ring, r: ring.r.map((v, k) => v + (target[k]! - v) * w) };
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
  const upperArmGirth = p.parts?.upperArm ?? UPPER_ARM_OF_CHEST * chestFrame;
  const armScaleAtUpper = upperArmGirth / ringPerimeter(upper.r);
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
  const capTop = armPlug[armPlug.length - 1]![0];
  for (const [dy, s] of armPlug) {
    // the cap leans in towards the torso as it rises, so that its top closes inside the shoulder and no flat shelf of it
    // sticks out past the shoulder's wall
    const u = Math.min(1, Math.max(0, (dy - CAP_LEAN_FROM) / (capTop - CAP_LEAN_FROM)));
    armL.unshift({ ...scaled(armTop, armTop.y + dy, s), cx: armTop.cx - CAP_LEAN * u * u * (3 - 2 * u) });
  }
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
    legSeamY: legTop.y,
    morph: {
      bust: { amount: bust.amount, frame: bust.frame },
      belly: { amount: belly.amount, frame: belly.frame },
      hip: { amount: hips.amount, frame: hips.frame },
      chestFrame,
      parts: { upperArm: upperArmGirth, neck: neckGirth, calf: calfScale * ringPerimeter(calfRing.r) },
    },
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
