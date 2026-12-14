/**
 * THE SOLVED BLEND-SHAPE BODY, POSED AND READ AS RINGS (pure maths, no WebGL).
 *
 * morphBody.ts solves the body's shape; this file stands it on the floor, swings its arms clear of the hips (or of
 * the garment), and slices its subdivided surface into the same ring stacks the ring mannequin is made of
 * (bodyModel.ts's BodyModel), so the garment (garment.ts) is cut to the body the shopper actually sees.
 *
 * Units: cm. x lateral (+x the body's left), y up, z to the front.
 */
import { H } from './bodyGeometry';
import { TEMPLATES, bodyOutline, ringAt, type BodyModel, type Ring } from './bodyModel';
import { MPART, type MorphData } from './morphData';
import { convexHull2, cross3, normalise, sub3, type P2 } from './morphBody';
import { COS, RADIAL, SIN, ringPerimeter, ringRadiusAt, ringWidth } from './ringMath';
import type { Subdivision } from './subdivide';

type V3 = [number, number, number];

/** Where the body's landmarks are, cm above the floor. */
export interface Levels {
  ankle: number;
  calf: number;
  knee: number;
  thigh: number;
  crotch: number;
  hip: number;
  waist: number;
  bust: number;
  shoulder: number;
  neckBase: number;
  neck: number;
  crown: number;
}

export interface Joints {
  shoulderL: V3;
  elbowL: V3;
  wristL: V3;
  shoulderR: V3;
  elbowR: V3;
  wristR: V3;
}

/** The layout fractions (bodyGeometry's H) that each landmark stands for, so code written for them finds it. */
const LEVEL_FRACTIONS: Array<[keyof Levels, number]> = [
  ['ankle', H.ankle],
  ['calf', H.calf],
  ['knee', H.knee],
  ['thigh', H.thigh],
  ['crotch', H.crotch],
  ['hip', H.hip],
  ['waist', H.waist],
  ['bust', H.chest],
  ['shoulder', H.shoulder],
  ['neckBase', H.neckBase],
  ['crown', 1],
];

/** A BodyModel cut from the mesh, plus what only a mesh can say exactly. */
export interface MeshBodyModel extends BodyModel {
  levels: Levels;
  joints: Joints;
  /** The left arm's frame: origin at the shoulder joint, columns x, y (up the arm), z, in world coordinates. */
  armFrame: { origin: V3; x: V3; y: V3; z: V3 };
}

// --- standing it up ------------------------------------------------------------------------------------------------

const meanY = (p: ArrayLike<number>, ids: readonly number[]): number => {
  let acc = 0;
  for (const v of ids) acc += p[v * 3 + 1]!;
  return acc / ids.length;
};

function anchor(data: MorphData, p: ArrayLike<number>, name: keyof MorphData['anchors'], scale: number): V3 {
  const a = data.anchors[name];
  let x = 0;
  let y = 0;
  let z = 0;
  for (const v of a.ids) {
    x += p[v * 3]!;
    y += p[v * 3 + 1]!;
    z += p[v * 3 + 2]!;
  }
  const m = a.ids.length;
  return [x / m + a.offset[0] * scale, y / m + a.offset[1] * scale, z / m + a.offset[2] * scale];
}

/** Move the body so its soles stand on y = 0 (in place). Returns how far it moved up. */
export function standOnFloor(data: MorphData, coarse: Float32Array): number {
  let sole = Infinity;
  for (const v of data.landmarks.sole) sole = Math.min(sole, coarse[v * 3 + 1]!);
  for (let i = 1; i < coarse.length; i += 3) coarse[i]! -= sole;
  return -sole;
}

export function levelsOf(data: MorphData, coarse: ArrayLike<number>): Levels {
  const lm = data.landmarks;
  let crown = -Infinity;
  for (const v of lm.crown) crown = Math.max(crown, coarse[v * 3 + 1]!);
  return {
    ankle: meanY(coarse, lm.ankle),
    calf: meanY(coarse, lm.calf),
    knee: meanY(coarse, lm.knee),
    thigh: meanY(coarse, lm.thigh),
    crotch: meanY(coarse, lm.crotch),
    hip: meanY(coarse, lm.hip),
    waist: meanY(coarse, lm.waist),
    bust: meanY(coarse, lm.bust),
    shoulder: (coarse[lm.acromionL[0]! * 3 + 1]! + coarse[lm.acromionR[0]! * 3 + 1]!) / 2,
    neckBase: meanY(coarse, lm.neckBase),
    neck: meanY(coarse, lm.neck),
    crown,
  };
}

export function jointsOf(data: MorphData, coarse: ArrayLike<number>, scale: number): Joints {
  const mirror = (v: V3): V3 => [-v[0], v[1], v[2]];
  const shoulderL = anchor(data, coarse, 'shoulderL', scale);
  const elbowL = anchor(data, coarse, 'elbowL', scale);
  const wristL = anchor(data, coarse, 'wristL', scale);
  // the sculpt and its targets are symmetric: the right arm's joints are the left's, mirrored
  return { shoulderL, elbowL, wristL, shoulderR: mirror(shoulderL), elbowR: mirror(elbowL), wristR: mirror(wristL) };
}

/**
 * Swing both arms out at the shoulders by `angle` (radians, in the body's frontal plane), each vertex by its share
 * (data.swing: 1 on the arm, fading over the shoulder). In place.
 */
export function swingArms(data: MorphData, coarse: Float32Array, joints: Joints, angle: number): void {
  if (angle === 0) return;
  for (let v = 0; v < data.vertexCount; v++) {
    const w = data.swing[v]!;
    if (w === 0) continue;
    const i = v * 3;
    const left = coarse[i]! > 0;
    const pivot = left ? joints.shoulderL : joints.shoulderR;
    const a = (left ? angle : -angle) * w;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dx = coarse[i]! - pivot[0];
    const dy = coarse[i + 1]! - pivot[1];
    coarse[i] = pivot[0] + dx * c - dy * s;
    coarse[i + 1] = pivot[1] + dx * s + dy * c;
  }
}

// --- slicing -------------------------------------------------------------------------------------------------------

/** The fine triangles of each body part (a triangle belongs to the part most of its corners do). */
export class PartTriangles {
  readonly byPart: Uint32Array[];

  constructor(sub: Subdivision, finePart: Uint8Array) {
    const lists: number[][] = [[], [], [], [], [], []];
    const t = sub.triangles;
    for (let i = 0; i < t.length; i += 3) {
      const a = finePart[t[i]!]!;
      const b = finePart[t[i + 1]!]!;
      const c = finePart[t[i + 2]!]!;
      const part = a === b || a === c ? a : b === c ? b : a;
      lists[part]!.push(t[i]!, t[i + 1]!, t[i + 2]!);
    }
    this.byPart = lists.map((l) => Uint32Array.from(l));
  }
}

/**
 * Triangles bucketed by their extent along an axis, for slicing many parallel planes: a plane at height s cuts only
 * the triangles in its bucket.
 */
class SliceIndex {
  private readonly lo: number;
  private readonly buckets: Uint32Array[];
  private readonly step = 1;

  constructor(
    private readonly fine: ArrayLike<number>,
    private readonly tris: Uint32Array,
    private readonly axis: V3,
  ) {
    const s = (v: number): number => fine[v * 3]! * axis[0] + fine[v * 3 + 1]! * axis[1] + fine[v * 3 + 2]! * axis[2];
    let lo = Infinity;
    let hi = -Infinity;
    const range = new Float64Array((tris.length / 3) * 2);
    for (let t = 0; t < tris.length; t += 3) {
      const a = s(tris[t]!);
      const b = s(tris[t + 1]!);
      const c = s(tris[t + 2]!);
      const mn = Math.min(a, b, c);
      const mx = Math.max(a, b, c);
      range[(t / 3) * 2] = mn;
      range[(t / 3) * 2 + 1] = mx;
      lo = Math.min(lo, mn);
      hi = Math.max(hi, mx);
    }
    this.lo = Number.isFinite(lo) ? lo : 0;
    const count = Number.isFinite(hi) ? Math.floor((hi - this.lo) / this.step) + 1 : 0;
    const lists: number[][] = Array.from({ length: count }, () => []);
    for (let t = 0; t < tris.length / 3; t++) {
      const b0 = Math.floor((range[t * 2]! - this.lo) / this.step);
      const b1 = Math.floor((range[t * 2 + 1]! - this.lo) / this.step);
      for (let b = b0; b <= b1; b++) lists[b]!.push(t);
    }
    this.buckets = lists.map((l) => Uint32Array.from(l));
  }

  /** The points where the plane {p : p . axis = s} cuts the surface, in the plane's (u, v) coordinates about `origin`. */
  cut(s: number, origin: V3, u: V3, v: V3, out: P2[] = []): P2[] {
    const b = Math.floor((s - this.lo) / this.step);
    const bucket = this.buckets[b];
    if (!bucket) return out;
    const { fine, tris, axis } = this;
    const d = (i: number): number => fine[i * 3]! * axis[0] + fine[i * 3 + 1]! * axis[1] + fine[i * 3 + 2]! * axis[2] - s;
    for (const t of bucket) {
      const corners = [tris[t * 3]!, tris[t * 3 + 1]!, tris[t * 3 + 2]!];
      const ds = corners.map(d);
      for (let e = 0; e < 3; e++) {
        const p = corners[e]!;
        const q = corners[(e + 1) % 3]!;
        const dp = ds[e]!;
        const dq = ds[(e + 1) % 3]!;
        if ((dp < 0 && dq >= 0) || (dp >= 0 && dq < 0)) {
          const f = dp / (dp - dq);
          const x = fine[p * 3]! + f * (fine[q * 3]! - fine[p * 3]!) - origin[0];
          const y = fine[p * 3 + 1]! + f * (fine[q * 3 + 1]! - fine[p * 3 + 1]!) - origin[1];
          const z = fine[p * 3 + 2]! + f * (fine[q * 3 + 2]! - fine[p * 3 + 2]!) - origin[2];
          out.push([x * u[0] + y * u[1] + z * u[2], x * v[0] + y * v[1] + z * v[2]]);
        }
      }
    }
    return out;
  }
}

/** The convex hull of a slice as a ring: its centroid, and its radius at each of the RADIAL angles. */
function hullRing(points: P2[], y: number): Ring | null {
  const hull = convexHull2(points);
  if (hull.length < 3) return null;
  // area centroid of the hull
  let area = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const w = a[0] * b[1] - b[0] * a[1];
    area += w;
    cx += (a[0] + b[0]) * w;
    cz += (a[1] + b[1]) * w;
  }
  if (Math.abs(area) < 1e-6) return null;
  cx /= 3 * area;
  cz /= 3 * area;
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
      const ax = a[0] - cx;
      const az = a[1] - cz;
      const t = (ax * ez - az * ex) / denom;
      const u = (ax * dz - az * dx) / denom;
      if (t > best && u >= -1e-9 && u <= 1 + 1e-9) best = t;
    }
    r[k] = Math.max(best, 0.05);
  }
  return { y, cx, cz, r };
}

const X: V3 = [1, 0, 0];
const Y: V3 = [0, 1, 0];
const Z: V3 = [0, 0, 1];
const ORIGIN: V3 = [0, 0, 0];

/** Ring spacing of the torso and the legs, cm. */
const RING_STEP = 1;
/** ... and of the arms. */
const ARM_STEP = 1.5;

/**
 * The ring model of a posed body (its fine, subdivided positions). `p` gives the sex (for the template, which the
 * garment does not use) and the part girths the shopper set, if any.
 */
export function meshBodyModel(
  data: MorphData,
  parts: PartTriangles,
  fine: ArrayLike<number>,
  levels: Levels,
  joints: Joints,
  measured: { upperArm: number; neck: number; calf: number; chest: number },
): MeshBodyModel {
  const { byPart } = parts;
  const merged = (ids: number[]): Uint32Array => {
    const total = ids.reduce((acc, id) => acc + byPart[id]!.length, 0);
    const out = new Uint32Array(total);
    let o = 0;
    for (const id of ids) {
      out.set(byPart[id]!, o);
      o += byPart[id]!.length;
    }
    return out;
  };

  // the torso, with the legs as well where they join it: below the waist the outline is the hull of everything
  const lower = new SliceIndex(fine, merged([MPART.torso, MPART.legL, MPART.legR]), Y);
  const torso: Ring[] = [];
  const bottom = levels.knee;
  const top = levels.neck;
  // above the armpit the shoulder's outline takes in the top of the arm as well (cloth goes over the shoulder cap)
  const arms = new SliceIndex(fine, merged([MPART.armL, MPART.armR]), Y);
  const armpitY = levels.shoulder - 0.5 * (levels.shoulder - levels.bust);
  for (let y = bottom; y <= top + 1e-6; y += RING_STEP) {
    const points = lower.cut(y, ORIGIN, X, Z);
    if (y >= armpitY) arms.cut(y, ORIGIN, X, Z, points);
    const ring = hullRing(points, y);
    if (ring) torso.push(ring);
  }

  // each leg on its own, up to just above the crotch
  const legRings = (part: number): Ring[] => {
    const index = new SliceIndex(fine, byPart[part]!, Y);
    const out: Ring[] = [];
    for (let y = levels.ankle; y <= levels.crotch + 2 + 1e-6; y += RING_STEP) {
      const ring = hullRing(index.cut(y, ORIGIN, X, Z), y);
      if (ring) out.push(ring);
    }
    return out;
  };
  const legL = legRings(MPART.legL);
  const legR = legRings(MPART.legR);

  // the left arm, in its own frame: up the line from the wrist to the shoulder joint, front kept to the front
  const pivot = joints.shoulderL;
  const down = normalise(sub3(joints.wristL, pivot)); // along the arm, towards the hand
  const ay = [-down[0], -down[1], -down[2]] as V3;
  const az0 = sub3(Z, ay.map((c) => c * (Z[0] * ay[0] + Z[1] * ay[1] + Z[2] * ay[2])));
  const az = normalise(az0);
  const ax = cross3(ay, az);
  const reach = Math.hypot(...sub3(joints.wristL, pivot));
  const armIndex = new SliceIndex(fine, byPart[MPART.armL]!, down);
  const s0 = pivot[0] * down[0] + pivot[1] * down[1] + pivot[2] * down[2];
  const armL: Ring[] = [];
  for (let t = reach + 4; t >= 0; t -= ARM_STEP) {
    const points = armIndex.cut(s0 + t, pivot, ax, az);
    if (points.length < 8) continue;
    const ring = hullRing(points, -t);
    if (ring) armL.push(ring);
  }
  // Near the shoulder the arm merges into the deltoid, which belongs to the torso: a plane there cuts only part of the
  // arm, and its hull is no arm section. Keep the sections that are whole (about as big as the upper arm's, centred on
  // the arm's line) and carry the highest whole one on up to the shoulder joint, widening a little into the deltoid,
  // so a sleeve made from them reaches inside the garment's shoulder instead of puffing out over it.
  const upper = armL.filter((r) => -r.y > reach * 0.2 && -r.y < reach * 0.45).map((r) => ringPerimeter(r.r));
  upper.sort((a, b) => a - b);
  const reference = upper[upper.length >> 1] ?? 0;
  if (reference > 0) {
    const radius = reference / (2 * Math.PI);
    const whole = (r: Ring): boolean => ringPerimeter(r.r) < reference * 1.15 && Math.hypot(r.cx, r.cz) < radius * 0.35;
    // from the elbow up, the first section that is not whole ends the arm
    let topIndex = armL.length - 1;
    for (let i = 0; i < armL.length; i++) {
      const r = armL[i]!;
      if (-r.y > reach * 0.2) continue;
      if (!whole(r)) {
        topIndex = i - 1;
        break;
      }
    }
    armL.length = Math.max(1, topIndex + 1);
    const top = armL[armL.length - 1]!;
    for (let y = top.y + ARM_STEP; y <= 1e-6; y += ARM_STEP) {
      const f = 1 + 0.06 * Math.min(1, (y - top.y) / Math.max(1e-6, -top.y));
      armL.push({ y, cx: top.cx * (y / top.y || 0), cz: top.cz * (y / top.y || 0), r: top.r.map((v) => v * f) });
    }
  }
  armL.sort((a, b) => a.y - b.y);
  const armR = armL.map((r) => ({ ...r, cx: -r.cx, r: r.r.map((_, k) => r.r[(RADIAL + RADIAL / 2 - k) % RADIAL]!) }));

  const shoulderRing = ringAt(torso, levels.shoulder - 1.5);
  const shoulderHalfWidth = ringWidth(shoulderRing.r) / 2;
  const headTop = levels.crown;
  const headBottom = levels.neck;

  return {
    template: TEMPLATES[data.sex === 'male' ? 'male' : 'female'],
    torso,
    legL,
    legR,
    armL,
    armR,
    pivot: { x: pivot[0], y: pivot[1], z: pivot[2] },
    shoulderHalfWidth,
    head: {
      cy: (headTop + headBottom) / 2,
      cz: 0,
      rx: 8,
      ry: (headTop - headBottom) / 2,
      rz: 10,
      rings: [],
    },
    scale: 1,
    crotchY: levels.crotch,
    legSeamY: levels.crotch,
    morph: {
      bust: { amount: 1, frame: 1 },
      belly: { amount: 0, frame: 1 },
      hip: { amount: 0, frame: 1 },
      chestFrame: measured.chest,
      parts: { upperArm: measured.upperArm, neck: measured.neck, calf: measured.calf },
    },
    level: levelMap(levels),
    armLength: reach,
    levels,
    joints,
    armFrame: { origin: pivot, x: ax, y: ay, z: az },
  };
}

/** Height of a layout fraction (bodyGeometry's H) on this body: piecewise linear between its landmarks. */
export function levelMap(levels: Levels): (f: number) => number {
  const knots: Array<[number, number]> = [[0, 0], ...LEVEL_FRACTIONS.map(([k, f]) => [f, levels[k]] as [number, number])];
  return (f) => {
    if (f <= 0) return f * knots[1]![1] / knots[1]![0];
    for (let i = 1; i < knots.length; i++) {
      const [f1, y1] = knots[i]!;
      if (f <= f1) {
        const [f0, y0] = knots[i - 1]!;
        return y0 + ((f - f0) / (f1 - f0)) * (y1 - y0);
      }
    }
    const [f0, y0] = knots[knots.length - 2]!;
    const [f1, y1] = knots[knots.length - 1]!;
    return y1 + ((f - f1) / (f1 - f0)) * (y1 - y0);
  };
}

/** The inverse of levelMap: the layout fraction of a height on this body. */
export function fractionMap(levels: Levels): (y: number) => number {
  const knots: Array<[number, number]> = [[0, 0], ...LEVEL_FRACTIONS.map(([k, f]) => [f, levels[k]] as [number, number])];
  return (y) => {
    for (let i = 1; i < knots.length; i++) {
      const [f1, y1] = knots[i]!;
      if (y <= y1 || i === knots.length - 1) {
        const [f0, y0] = knots[i - 1]!;
        return f0 + ((y - y0) / (y1 - y0)) * (f1 - f0);
      }
    }
    return 1;
  };
}

// --- arms clear of the body ----------------------------------------------------------------------------------------

/** The largest swing the arms take, radians. */
const MAX_SWING = (28 * Math.PI) / 180;

/**
 * The smallest extra swing (radians) that keeps the forearm and hand of the posed body outside `outline(y)` (radii
 * about the torso's centre, the clearance included): the body's own outline, or the garment's where it is wider.
 * Only the arm below the middle of the upper arm counts: the armpit is meant to touch.
 */
export function swingNeeded(
  data: MorphData,
  coarse: ArrayLike<number>,
  joints: Joints,
  outline: (y: number) => Ring | null,
): number {
  const pivot = joints.shoulderL;
  const elbow = joints.elbowL;
  const from = (pivot[1] + elbow[1]) / 2;
  const points: Array<[number, number, number, number]> = [];
  for (let v = 0; v < data.vertexCount; v++) {
    if (data.part[v] !== MPART.armL) continue;
    const y = coarse[v * 3 + 1]!;
    if (y > from) continue;
    points.push([coarse[v * 3]!, y, coarse[v * 3 + 2]!, data.swing[v]!]);
  }
  // outlines cached per cm of height
  const cache = new Map<number, Ring | null>();
  const ringFor = (y: number): Ring | null => {
    const key = Math.round(y);
    if (!cache.has(key)) cache.set(key, outline(key));
    return cache.get(key)!;
  };
  const clears = (angle: number): boolean => {
    for (const [x0, y0, z, w] of points) {
      const a = angle * w;
      const dx = x0 - pivot[0];
      const dy = y0 - pivot[1];
      const x = pivot[0] + dx * Math.cos(a) - dy * Math.sin(a);
      const y = pivot[1] + dx * Math.sin(a) + dy * Math.cos(a);
      const ring = ringFor(y);
      if (!ring) continue;
      const ex = x - ring.cx;
      const ez = z - ring.cz;
      const rho = Math.hypot(ex, ez);
      if (rho < ringRadiusAt(ring.r, Math.atan2(ez, ex))) return false;
    }
    return true;
  };
  if (clears(0)) return 0;
  if (!clears(MAX_SWING)) return MAX_SWING;
  let lo = 0;
  let hi = MAX_SWING;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2;
    if (clears(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** The body's own outline (bodyModel's bodyOutline), as `swingNeeded` wants it. */
export function bodyOutlineFn(model: BodyModel): (y: number) => Ring | null {
  const lowest = model.torso[0]?.y ?? 0;
  return (y) => (y < lowest ? null : bodyOutline(model, y));
}

/** The girth of a ring (for tests and readouts). */
export function girthOf(ring: Ring): number {
  return ringPerimeter(ring.r);
}
