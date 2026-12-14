/**
 * THE BLEND-SHAPE MANNEQUIN (pure maths, no WebGL).
 *
 * The body is a sculpted MakeHuman base mesh reshaped by artist-made targets (morphData.ts), the way a game's
 * character creator works: the weight macro (fat all over: belly, hips, thighs, arms, neck, face, in the proportions
 * a real body puts it on), the muscle macro, the bust, and local targets for each measurement (waist, hips, thigh,
 * shoulder width, arm and leg length, ...).
 *
 * The sliders are measurements in cm, not target amounts, so the amounts are *solved*:
 *   - every measurement the shopper gives (chest, waist, hip, thigh, shoulder width, arm length, back length, leg
 *     length, height, and any part girth they set) is met, typically to a few hundredths of a millimetre and always
 *     within a millimetre, measured on the subdivided surface they see, the way a tape measure would (the convex hull
 *     of a horizontal slice). Lengths that cannot all be met together give way; the girths do not;
 *   - of all the bodies that meet them, the solver picks the one whose target amounts are closest to the shape
 *     controls' wishes (SHAPE_PRIORS, IDEAL), each weighed by how unusual it is (the costs in UNKNOWNS). The weight macro is cheap, so when
 *     several girths grow together the body puts on weight naturally (the arms, neck and face follow); a local target
 *     is dearer, so a single slider still reshapes mostly its own region, with a little of the build following.
 * Positions are linear in the amounts, so the problem (a stiff penalty on every miss plus the shape costs, within the
 * targets' ranges) is solved by damped Gauss-Newton in a few iterations, warm-started from the previous slider
 * position. It runs in a worker (morphWorker.ts), so a drag never waits for it.
 *
 * Units: cm. x lateral (+x the body's left), y up, z to the front. The feet stand on y = 0.
 */
import type { BodyParams } from './bodyGeometry';
import { MPART, type MorphData } from './morphData';
import { buildSubdivision, subdividePositions, type Subdivision } from './subdivide';

// --- the unknowns: target amounts ---------------------------------------------------------------------------------

/** A target recipe: target name -> share. An unknown uses its `plus` recipe above zero and its `minus` below. */
type Recipe = Record<string, number>;

interface UnknownDef {
  key: UnknownKey;
  plus: Recipe;
  minus: Recipe;
  /** Cost of moving this unknown by one cm of its `unit` measurement (squared in the objective). */
  cost: number;
  /** The measurement whose change normalises the cost (cm per unit amount, taken on the base body). */
  unit: MeasureKey;
  lo: number;
  hi: number;
}

export type UnknownKey =
  | 'weight'
  | 'muscle'
  | 'cup'
  | 'firm'
  | 'bust'
  | 'underbust'
  | 'waist'
  | 'belly'
  | 'hips'
  | 'buttocks'
  | 'thigh'
  | 'shoulder'
  | 'back'
  | 'legLen'
  | 'armLen'
  | 'upperarm'
  | 'neck'
  | 'neckLen'
  | 'calf'
  | 'breastLift'
  | 'scale';

/**
 * Costs per cm of change. Lower is easier: the solver reaches for the cheap ones first. The shape targets (muscle,
 * the bust's firmness and lift, the belly) are dear: they follow their shape controls and are not used to make up a
 * girth, which is the size targets' job. Tuned by eye so that
 *   - moving the waist alone mostly reshapes the waist and belly, and a little of the build follows;
 *   - moving chest, waist and hip together (a bigger person) is mostly the weight macro: fat goes everywhere;
 *   - the shape controls' priors (bust fullness, belly, seat, muscle) hold even when a girth slider moves.
 */
const UNKNOWNS: UnknownDef[] = [
  { key: 'weight', plus: { 'weight+': 1 }, minus: { 'weight-': 1 }, cost: 0.3, unit: 'waist', lo: -1.2, hi: 6 },
  { key: 'muscle', plus: { 'muscle+': 1 }, minus: { 'muscle-': 1 }, cost: 200, unit: 'chest', lo: -1.2, hi: 1.6 },
  { key: 'cup', plus: { 'cup+': 1 }, minus: { 'cup-': 1 }, cost: 6, unit: 'chest', lo: -1.2, hi: 2.2 },
  { key: 'firm', plus: { 'firm+': 1 }, minus: { 'firm-': 1 }, cost: 2000, unit: 'chest', lo: -1, hi: 1 },
  { key: 'breastLift', plus: { 'breastLift+': 1 }, minus: { 'breastLift-': 1 }, cost: 60, unit: 'chest', lo: -1, hi: 1 },
  { key: 'bust', plus: { 'bust+': 1 }, minus: { 'bust-': 1 }, cost: 3, unit: 'chest', lo: -4, hi: 6 },
  { key: 'underbust', plus: { 'underbust+': 1 }, minus: { 'underbust-': 1 }, cost: 0.8, unit: 'chest', lo: -3, hi: 4 },
  { key: 'waist', plus: { 'waist+': 1 }, minus: { 'waist-': 1 }, cost: 1, unit: 'waist', lo: -4, hi: 6 },
  { key: 'belly', plus: { 'belly+': 0.35 }, minus: { 'belly-': 1 }, cost: 60, unit: 'waist', lo: -1, hi: 3 },
  { key: 'hips', plus: { 'hips+': 1 }, minus: { 'hips-': 1 }, cost: 1, unit: 'hip', lo: -4, hi: 6 },
  { key: 'buttocks', plus: { 'buttocks+': 1 }, minus: { 'buttocks-': 1 }, cost: 4, unit: 'hip', lo: -1.5, hi: 2.5 },
  { key: 'thigh', plus: { 'thigh+': 1 }, minus: { 'thigh-': 1 }, cost: 1, unit: 'thigh', lo: -4, hi: 6 },
  { key: 'shoulder', plus: { 'shoulder+': 1 }, minus: { 'shoulder-': 1 }, cost: 1, unit: 'shoulder', lo: -4, hi: 6 },
  { key: 'back', plus: { 'back+': 1 }, minus: { 'back-': 1 }, cost: 1, unit: 'backLength', lo: -4, hi: 5 },
  {
    key: 'legLen',
    plus: { 'upperlegLen+': 0.55, 'lowerlegLen+': 0.45 },
    minus: { 'upperlegLen-': 0.55, 'lowerlegLen-': 0.45 },
    cost: 1,
    unit: 'legLength',
    lo: -4,
    hi: 5,
  },
  {
    key: 'armLen',
    plus: { 'upperarmLen+': 0.5, 'lowerarmLen+': 0.5 },
    minus: { 'upperarmLen-': 0.5, 'lowerarmLen-': 0.5 },
    cost: 1,
    unit: 'sleeve',
    lo: -4,
    hi: 5,
  },
  { key: 'upperarm', plus: { 'upperarm+': 1 }, minus: { 'upperarm-': 1 }, cost: 1.3, unit: 'upperArm', lo: -4, hi: 6 },
  { key: 'neck', plus: { 'neck+': 1 }, minus: { 'neck-': 1 }, cost: 1.3, unit: 'neck', lo: -4, hi: 6 },
  { key: 'calf', plus: { 'calf+': 1 }, minus: { 'calf-': 1 }, cost: 1.3, unit: 'calf', lo: -4, hi: 6 },
  // the neck's length: what lets the height, back and leg lengths all be met when they leave a little more or less
  // for the head and neck than the scaled sculpt has
  { key: 'neckLen', plus: { 'neckLen+': 1 }, minus: { 'neckLen-': 1 }, cost: 1.5, unit: 'height', lo: -2, hi: 2 },
];

/**
 * The overall size: the log of a uniform scale about the floor. Its prior is the scale that alone would give the
 * asked height, and it costs like a local target per cm of height, so a taller body is mostly a scaled one (the head
 * grows with it) and the leg and back lengths take only what the sliders ask beyond that.
 */
const SCALE_COST = 30;

// --- measurements -------------------------------------------------------------------------------------------------

export type MeasureKey =
  | 'chest'
  | 'waist'
  | 'hip'
  | 'thigh'
  | 'shoulder'
  | 'sleeve'
  | 'backLength'
  | 'legLength'
  | 'height'
  | 'upperArm'
  | 'neck'
  | 'calf';

export const MEASURES: readonly MeasureKey[] = [
  'chest',
  'waist',
  'hip',
  'thigh',
  'shoulder',
  'sleeve',
  'backLength',
  'legLength',
  'height',
  'upperArm',
  'neck',
  'calf',
];

export type Measurements = Record<MeasureKey, number>;

/**
 * Where the shape controls rest at 0: the sculpt with a lifted, firm bust, as a fashion mannequin is made. The
 * measurements still decide the size; these only decide the shape when nothing else does.
 */
const IDEAL: Partial<Record<UnknownKey, number>> = { firm: 0.4, breastLift: 0.3 };

/** Shape controls (BodyShape, -1..1) as priors on unknowns: unknown -> amount at +1 (and minus that at -1). */
const SHAPE_PRIORS: Record<string, Partial<Record<UnknownKey, number>>> = {
  muscle: { muscle: 1 },
  bustFullness: { cup: 1.1 },
  bustDrop: { firm: -0.9, breastLift: -0.8 },
  belly: { belly: 1.6 },
  seat: { buttocks: 1.3 },
};

// --- length calibration --------------------------------------------------------------------------------------------

/**
 * The lengths (shoulder width, arm, back and leg length) are not tape conventions in the fit engine: its estimator
 * gives them as plain proportions of height (packages/fit-engine/src/body.ts, its anchors below). The mesh measures
 * them as a tailor would (shoulder point to shoulder point, shoulder point over the elbow to the wrist, the nape to
 * the waist, the waist to the ankle), and each is scaled once so that the base body, at the anchor's height, measures
 * what the estimator gives the anchor. So an estimated average body keeps the sculpt's natural proportions instead of
 * being stretched to a different convention, and every slider still moves its length centimetre for centimetre.
 */
const LENGTH_ANCHORS = {
  female: { height: 160, shoulder: 38, sleeve: 52, backLength: 38, legLength: 93 },
  male: { height: 173, shoulder: 44, sleeve: 56, backLength: 42, legLength: 100 },
} as const;
/** The estimator's cm per cm of height for these lengths. */
const LENGTH_PER_CM = { shoulder: 0.12, sleeve: 0.32, backLength: 0.22, legLength: 0.5 } as const;
type LengthKey = keyof typeof LENGTH_PER_CM;
const LENGTH_KEYS = Object.keys(LENGTH_PER_CM) as LengthKey[];

// --- precomputed measurement geometry -----------------------------------------------------------------------------

interface Prepared {
  unknowns: UnknownDef[];
  /** Fine vertices the measurement bands use: base positions and each unknown's plus and minus deltas. */
  fineIds: Uint32Array;
  fineBase: Float32Array;
  fineDelta: Array<{ plus: Float32Array; minus: Float32Array }>;
  /** Band triangles, as triples of indices into fineIds. */
  bands: Record<SliceKey, Uint32Array>;
  /** Coarse vertices the landmarks and joints use (slot -> vertex), their base and deltas. */
  slot: Int32Array;
  markIds: Uint32Array;
  markBase: Float32Array;
  markDelta: Array<{ plus: Float32Array; minus: Float32Array }>;
  /** Which measurements each unknown can move (the rest are skipped when its Jacobian column is taken). */
  touches: Array<Set<MeasureKey>>;
  /** Area-weighted RMS displacement of the whole surface per unit amount, cm (the cost's yardstick). */
  unitGain: Float64Array;
  /** Length calibration factors (see LENGTH_ANCHORS). */
  calibration: Record<LengthKey, number>;
}

type SliceKey = 'chest' | 'waist' | 'hip' | 'thigh' | 'neck' | 'calf' | 'upperArm';
const SLICE_KEYS: readonly SliceKey[] = ['chest', 'waist', 'hip', 'thigh', 'neck', 'calf', 'upperArm'];

/** A body's state as the measurements read it: fine band positions, landmark positions, the scale. */
interface State {
  F: Float32Array;
  L: Float32Array;
  s: number;
}

export interface MorphSolution {
  /** Amount of every unknown, then `scale` (a log). */
  x: Float64Array;
  /** What the solved body measures. */
  measured: Measurements;
  /** Largest miss of a constrained measurement, cm. */
  error: number;
}

/** What a met measurement may miss by, cm (the tests hold the solver to it; it stops on SETTLED). */
export const TOLERANCE = 0.01;

/** ... and stops once a step moves no amount by more than this (a 0.1 mm change of the surface, about). */
const SETTLED = 0.003;

/** Half-height of the band of triangles a slice may cut, cm (on the base body). */
const BAND_CM = 5;

/**
 * The body, ready to be solved and evaluated. Build once per data set (it subdivides and precomputes the
 * measurement bands); `solve` and `positions` are then cheap.
 */
export class MorphBody {
  readonly data: MorphData;
  readonly sub: Subdivision;
  readonly finePart: Uint8Array;
  private prep!: Prepared;
  /** The base body's height, cm. */
  baseHeight = 0;
  /** RMS displacement of a unit change of the scale's log (the base body's own RMS distance from the origin), cm. */
  private scaleGain = 1;
  /** Recipes resolved to target deltas, per unknown (full vertex arrays). */
  private readonly full: Array<{ plus: Array<[Float32Array, Uint32Array, number]>; minus: Array<[Float32Array, Uint32Array, number]> }>;
  /** The last Jacobian, reused while it still converges (slider drags move little at a time). */
  private lastJ: { J: Float64Array; keys: string } | null = null;
  /** How much work the last solve took (for tests and tuning). */
  stats = { jacobians: 0 };

  constructor(data: MorphData) {
    this.data = data;
    const unknowns = UNKNOWNS.filter((u) => recipeExists(data, u.plus) || recipeExists(data, u.minus));
    const resolve = (r: Recipe): Array<[Float32Array, Uint32Array, number]> =>
      Object.entries(r)
        .filter(([name]) => data.targets.has(name))
        .map(([name, share]) => [data.targets.get(name)!.delta, data.targets.get(name)!.ids, share]);
    this.full = unknowns.map((u) => ({ plus: resolve(u.plus), minus: resolve(u.minus) }));
    this.sub = buildSubdivision(data.vertexCount, data.faceSizes, data.faceIndices);
    this.finePart = Uint8Array.from(this.sub.nearest, (v) => data.part[v]!);
    this.prepare(unknowns);
  }

  get unknownKeys(): UnknownKey[] {
    return this.prep.unknowns.map((u) => u.key);
  }

  // ---- evaluation -------------------------------------------------------------------------------------------------

  /** Coarse positions for amounts x (before the arm swing and the floor; see morphPose.ts). */
  positions(x: ArrayLike<number>, out = new Float32Array(this.data.vertexCount * 3)): Float32Array {
    out.set(this.data.base);
    this.full.forEach((recipe, j) => {
      const a = x[j]!;
      if (a === 0) return;
      const amount = Math.abs(a);
      for (const [delta, ids, share] of a > 0 ? recipe.plus : recipe.minus) {
        const w = amount * share;
        for (let i = 0; i < ids.length; i++) {
          const v = ids[i]! * 3;
          out[v]! += w * delta[v]!;
          out[v + 1]! += w * delta[v + 1]!;
          out[v + 2]! += w * delta[v + 2]!;
        }
      }
    });
    const s = Math.exp(x[this.prep.unknowns.length]!);
    if (s !== 1) for (let i = 0; i < out.length; i++) out[i]! *= s;
    return out;
  }

  /** A joint's position on coarse positions of a body with scale `scale` (see morphData's anchors). */
  joint(positions: ArrayLike<number>, name: keyof MorphData['anchors'], scale: number): [number, number, number] {
    const a = this.data.anchors[name];
    const c = centroid(positions, a.ids);
    return [c[0] + a.offset[0] * scale, c[1] + a.offset[1] * scale, c[2] + a.offset[2] * scale];
  }

  /** The measurements of the body with amounts x (calibrated, as the sliders read them). */
  measure(x: ArrayLike<number>): Measurements {
    return this.measureState(this.state(x));
  }

  // ---- the solver -------------------------------------------------------------------------------------------------

  /** Target values for the constrained measurements, and the priors from the shape controls. */
  goals(p: BodyParams): { targets: Partial<Measurements>; priors: Float64Array } {
    const targets: Partial<Measurements> = { chest: p.chest, waist: p.waist, hip: p.hip, thigh: p.thigh, height: p.heightCm };
    if (p.shoulder !== undefined) targets.shoulder = p.shoulder;
    if (p.sleeve !== undefined) targets.sleeve = p.sleeve;
    if (p.backLength !== undefined) targets.backLength = p.backLength;
    if (p.legLength !== undefined) targets.legLength = p.legLength;
    if (p.parts?.upperArm !== undefined) targets.upperArm = p.parts.upperArm;
    if (p.parts?.neck !== undefined) targets.neck = p.parts.neck;
    if (p.parts?.calf !== undefined) targets.calf = p.parts.calf;

    const priors = new Float64Array(this.prep.unknowns.length + 1);
    priors[this.prep.unknowns.length] = Math.log(p.heightCm / this.baseHeight);
    for (const [key, amount] of Object.entries(IDEAL)) {
      const j = this.prep.unknowns.findIndex((u) => u.key === key);
      if (j >= 0) priors[j] = amount!;
    }
    const shape = (p.shape ?? {}) as Record<string, number | undefined>;
    for (const [control, wish] of Object.entries(SHAPE_PRIORS)) {
      const value = Math.max(-1, Math.min(1, shape[control] ?? 0));
      if (value === 0) continue;
      for (const [key, amount] of Object.entries(wish)) {
        const j = this.prep.unknowns.findIndex((u) => u.key === key);
        if (j >= 0) priors[j]! += value * amount!;
      }
    }
    return { targets, priors };
  }

  /**
   * Solve the target amounts for a body: every given measurement met, the amounts otherwise as close to the shape
   * controls' wishes as the costs allow. `warm` (the previous solution) makes it quicker; the result does not
   * depend on it beyond a hundredth of a millimetre or so.
   */
  solve(p: BodyParams, warm?: MorphSolution, iterations = 12): MorphSolution {
    const first = this.solveWith(p, warm, iterations, 1);
    // lengths that cannot all be met together (a height shorter than the back and legs asked): let them give, so the
    // girths the garment is fitted to are met all the same
    let lengthMiss = 0;
    for (const key of LENGTH_ROWS) {
      const want = key === 'height' ? p.heightCm : p[key as Exclude<MeasureKey, 'height' | 'upperArm' | 'neck' | 'calf'>];
      if (want !== undefined) lengthMiss = Math.max(lengthMiss, Math.abs(first.measured[key] - want));
    }
    return lengthMiss > CONFLICT_CM ? this.solveWith(p, first, iterations, LENGTH_SHARE) : first;
  }

  private solveWith(p: BodyParams, warm: MorphSolution | undefined, iterations: number, lengthShare: number): MorphSolution {
    const { targets, priors } = this.goals(p);
    const keys = MEASURES.filter((m) => targets[m] !== undefined);
    const n = this.prep.unknowns.length + 1;
    const k = keys.length;
    const x = Float64Array.from(warm?.x ?? priors, (v, j) => clampUnknown(this.prep.unknowns[j], v));
    // prior stiffness per unknown: its cost times its squared RMS surface displacement per unit
    const c = new Float64Array(n);
    this.prep.unknowns.forEach((u, j) => (c[j] = u.cost * this.prep.unitGain[j]! ** 2));
    c[n - 1] = SCALE_COST * this.scaleGain * this.scaleGain;
    const goal = Float64Array.from(keys, (key) => targets[key]!);
    const w = Float64Array.from(keys, (key) => (LENGTH_ROWS.has(key) ? MISS_WEIGHT * lengthShare : MISS_WEIGHT));
    const residual = (m: Measurements): Float64Array => Float64Array.from(keys, (key, i) => m[key] - goal[i]!);
    const objective = (v: Float64Array, rr: Float64Array): number => {
      let acc = 0;
      for (let i = 0; i < k; i++) acc += w[i]! * rr[i]! * rr[i]!;
      for (let j = 0; j < n; j++) acc += c[j]! * (v[j]! - priors[j]!) ** 2;
      return acc;
    };

    const only = new Set(keys);
    const measureKeys = (v: Float64Array): Measurements => this.measureState(this.state(v), only);
    let measured = measureKeys(x);
    let r = residual(measured);
    let phi = objective(x, r);
    const signature = keys.join(',');
    let J = this.lastJ?.keys === signature ? this.lastJ.J : null;
    let fresh = false;
    let damping = 1e-3;
    let jacobians = 0;
    for (let it = 0; it < iterations; it++) {
      if (!J) {
        J = sparsify(this.jacobian(x, keys), keys, n);
        fresh = true;
        jacobians++;
      }
      const next = dampedStep(J, w, c, priors, x, r, n, k, damping, this.prep.unknowns);
      let moved = 0;
      for (let j = 0; j < n; j++) moved = Math.max(moved, Math.abs(next[j]! - x[j]!));
      if (moved < 1e-6) {
        if (fresh) break;
        J = null;
        continue;
      }
      const m = measureKeys(next);
      const rr = residual(m);
      const phiNext = objective(next, rr);
      if (phiNext < phi) {
        const before = phi;
        x.set(next);
        measured = m;
        r = rr;
        phi = phiNext;
        damping = Math.max(1e-6, damping * 0.3);
        // settled: the steps no longer move the body (the slider values met, or as nearly as they can be together)
        if (moved < SETTLED) break;
        // the Jacobian was taken at the old point: keep it while it still halves the objective, retake it otherwise
        if (phi > 0.5 * before) J = null;
        fresh = false;
      } else if (fresh) {
        damping *= 10; // a kink (the plus and minus halves of a target differ) or a curve: take a shorter step
        if (damping > 1e6) break;
      } else {
        J = null;
      }
    }
    if (J) this.lastJ = { J, keys: signature };
    this.stats = { jacobians };
    // the slices that were not constrained, for the part readouts
    measured = { ...this.measure(x), ...Object.fromEntries(keys.map((key) => [key, measured[key]])) };
    return { x, measured, error: maxAbs(r) };
  }

  private jacobian(x: Float64Array, keys: MeasureKey[]): Float64Array {
    const n = this.prep.unknowns.length + 1;
    const J = new Float64Array(keys.length * n);
    const base = this.state(x);
    const only = new Set(keys);
    const at = this.measureState(base, only);
    const h = 0.02;
    for (let j = 0; j < n; j++) {
      if (j === n - 1) {
        const f = Math.exp(h);
        const m = this.measureState({ F: base.F.map((v) => v * f), L: base.L.map((v) => v * f), s: base.s * f }, only);
        keys.forEach((k, i) => (J[i * n + j] = (m[k] - at[k]) / h));
        continue;
      }
      const touched = this.prep.touches[j]!;
      if (!keys.some((k) => touched.has(k))) continue;
      // a central difference: across the kink at zero it averages the two halves' slopes
      const some = new Set(keys.filter((key) => touched.has(key)));
      const mp = this.measureState(this.shifted(base, j, x[j]!, x[j]! + h), some);
      const mm = this.measureState(this.shifted(base, j, x[j]!, x[j]! - h), some);
      keys.forEach((k, i) => (J[i * n + j] = touched.has(k) ? (mp[k] - mm[k]) / (2 * h) : 0));
    }
    return J;
  }

  /** The state with unknown j moved from amount a to amount b. */
  private shifted(st: State, j: number, a: number, b: number): State {
    const { fineDelta, markDelta } = this.prep;
    const move = (src: Float32Array, d: { plus: Float32Array; minus: Float32Array }): Float32Array => {
      const out = Float32Array.from(src);
      const add = (amount: number, sign: number): void => {
        const arr = amount >= 0 ? d.plus : d.minus;
        const w = Math.abs(amount) * sign * st.s;
        if (w === 0) return;
        for (let i = 0; i < out.length; i++) out[i]! += w * arr[i]!;
      };
      add(b, 1);
      add(a, -1);
      return out;
    };
    return { F: move(st.F, fineDelta[j]!), L: move(st.L, markDelta[j]!), s: st.s };
  }

  private state(x: ArrayLike<number>): State {
    const { fineBase, fineDelta, markBase, markDelta, unknowns } = this.prep;
    const F = Float32Array.from(fineBase);
    const L = Float32Array.from(markBase);
    unknowns.forEach((_, j) => {
      const a = x[j]!;
      if (a === 0) return;
      const w = Math.abs(a);
      const df = a > 0 ? fineDelta[j]!.plus : fineDelta[j]!.minus;
      const dl = a > 0 ? markDelta[j]!.plus : markDelta[j]!.minus;
      for (let i = 0; i < F.length; i++) F[i]! += w * df[i]!;
      for (let i = 0; i < L.length; i++) L[i]! += w * dl[i]!;
    });
    const s = Math.exp(x[unknowns.length]!);
    if (s !== 1) {
      for (let i = 0; i < F.length; i++) F[i]! *= s;
      for (let i = 0; i < L.length; i++) L[i]! *= s;
    }
    return { F, L, s };
  }

  /** Raw (uncalibrated) measurements of a state. */
  /** The measurements (uncalibrated); with `only`, the slices not in it are skipped (NaN): they are the dear part. */
  private rawMeasure(st: State, only?: ReadonlySet<MeasureKey>): Measurements {
    const { slot, bands } = this.prep;
    const lm = this.data.landmarks;
    const { F, L, s } = st;
    const at = (v: number): [number, number, number] => {
      const i = slot[v]! * 3;
      return [L[i]!, L[i + 1]!, L[i + 2]!];
    };
    const meanY = (ids: readonly number[]): number => {
      let acc = 0;
      for (const v of ids) acc += L[slot[v]! * 3 + 1]!;
      return acc / ids.length;
    };
    const joint = (name: keyof MorphData['anchors']): [number, number, number] => {
      const a = this.data.anchors[name];
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const v of a.ids) {
        const i = slot[v]! * 3;
        cx += L[i]!;
        cy += L[i + 1]!;
        cz += L[i + 2]!;
      }
      const m = a.ids.length;
      return [cx / m + a.offset[0] * s, cy / m + a.offset[1] * s, cz / m + a.offset[2] * s];
    };
    const hslice = (key: SliceKey, y: number): number =>
      only && !only.has(key)
        ? NaN
        : perimeter2(convexHull2(slicePoints(F, bands[key], [0, y, 0], [0, 1, 0], [1, 0, 0], [0, 0, 1])));
    let crown = -Infinity;
    for (const v of lm.crown) crown = Math.max(crown, at(v)[1]);
    let sole = Infinity;
    for (const v of lm.sole) sole = Math.min(sole, at(v)[1]);
    const waistY = meanY(lm.waist);
    const acrL = at(lm.acromionL[0]!);
    const acrR = at(lm.acromionR[0]!);
    const shoulderJ = joint('shoulderL');
    const elbow = joint('elbowL');
    const wrist = joint('wristL');
    const f = lm.upperArmAt[0];
    const armPoint = [0, 1, 2].map((c) => shoulderJ[c]! + (elbow[c]! - shoulderJ[c]!) * f);
    const n = normalise(sub3(elbow, shoulderJ));
    const u = normalise(cross3(n, [0, 0, 1]));
    const v = cross3(n, u);
    return {
      chest: hslice('chest', meanY(lm.bust)),
      waist: hslice('waist', waistY),
      hip: hslice('hip', meanY(lm.hip)),
      thigh: hslice('thigh', meanY(lm.thigh)),
      neck: hslice('neck', meanY(lm.neck)),
      calf: hslice('calf', meanY(lm.calf)),
      upperArm: only && !only.has('upperArm') ? NaN : perimeter2(convexHull2(slicePoints(F, bands.upperArm, armPoint, n, u, v))),
      shoulder: Math.abs(acrL[0] - acrR[0]),
      sleeve: dist3(acrL, elbow) + dist3(elbow, wrist),
      backLength: at(lm.neckBase[0]!)[1] - waistY,
      legLength: waistY - meanY(lm.ankle),
      height: crown - sole,
    };
  }

  private measureState(st: State, only?: ReadonlySet<MeasureKey>): Measurements {
    const m = this.rawMeasure(st, only);
    const c = this.prep?.calibration;
    if (c) for (const k of LENGTH_KEYS) m[k] *= c[k];
    return m;
  }

  // ---- precomputation ---------------------------------------------------------------------------------------------

  private prepare(unknowns: UnknownDef[]): void {
    const { data, sub } = this;
    const finePart = this.finePart;
    const base = data.base;
    const fineOf = (coarse: Float32Array): Float32Array => subdividePositions(sub, coarse);
    const fineBaseAll = fineOf(base);
    const lm = data.landmarks;
    const meanBaseY = (ids: readonly number[]): number => ids.reduce((acc, v) => acc + base[v * 3 + 1]!, 0) / ids.length;
    const tris = sub.triangles;
    const triCount = tris.length / 3;
    const bandAround = (parts: number[], point: readonly number[], normal: readonly number[]): number[] => {
      const nn = normalise(normal);
      const out: number[] = [];
      for (let t = 0; t < triCount; t++) {
        let lo = Infinity;
        let hi = -Infinity;
        let ok = true;
        for (let c = 0; c < 3; c++) {
          const fv = tris[t * 3 + c]!;
          if (!parts.includes(finePart[fv]!)) {
            ok = false;
            break;
          }
          const v = fv * 3;
          const d = (fineBaseAll[v]! - point[0]!) * nn[0] + (fineBaseAll[v + 1]! - point[1]!) * nn[1] + (fineBaseAll[v + 2]! - point[2]!) * nn[2];
          lo = Math.min(lo, d);
          hi = Math.max(hi, d);
        }
        if (ok && hi > -BAND_CM && lo < BAND_CM) out.push(tris[t * 3]!, tris[t * 3 + 1]!, tris[t * 3 + 2]!);
      }
      return out;
    };
    const up = [0, 1, 0];
    const at = (y: number): number[] => [0, y, 0];
    const torso = [MPART.torso];
    const sJ = this.joint(base, 'shoulderL', 1);
    const eJ = this.joint(base, 'elbowL', 1);
    const f = lm.upperArmAt[0];
    const rawBands: Record<SliceKey, number[]> = {
      chest: bandAround(torso, at(meanBaseY(lm.bust)), up),
      waist: bandAround(torso, at(meanBaseY(lm.waist)), up),
      hip: bandAround([MPART.torso, MPART.legL, MPART.legR], at(meanBaseY(lm.hip)), up),
      thigh: bandAround([MPART.legL], at(meanBaseY(lm.thigh)), up),
      neck: bandAround([MPART.torso, MPART.head], at(meanBaseY(lm.neck)), up),
      calf: bandAround([MPART.legL], at(meanBaseY(lm.calf)), up),
      upperArm: bandAround([MPART.armL], [0, 1, 2].map((c) => sJ[c]! + (eJ[c]! - sJ[c]!) * f), sub3(eJ, sJ)),
    };

    const fineSet = new Set<number>();
    for (const b of Object.values(rawBands)) for (const v of b) fineSet.add(v);
    const fineIds = Uint32Array.from([...fineSet].sort((a, b) => a - b));
    const fineSlot = new Map<number, number>();
    fineIds.forEach((v, i) => fineSlot.set(v, i));
    const bands = Object.fromEntries(
      SLICE_KEYS.map((k) => [k, Uint32Array.from(rawBands[k], (v) => fineSlot.get(v)!)]),
    ) as Record<SliceKey, Uint32Array>;

    const markSet = new Set<number>();
    for (const key of Object.keys(lm) as Array<keyof typeof lm>) {
      if (key === 'upperArmAt') continue;
      for (const v of lm[key] as number[]) markSet.add(v);
    }
    for (const a of Object.values(data.anchors)) for (const v of a.ids) markSet.add(v);
    const markIds = Uint32Array.from([...markSet].sort((a, b) => a - b));
    const slot = new Int32Array(data.vertexCount).fill(-1);
    markIds.forEach((v, i) => (slot[v] = i));

    const pickFine = (fineAll: Float32Array): Float32Array => {
      const out = new Float32Array(fineIds.length * 3);
      fineIds.forEach((v, i) => out.set(fineAll.subarray(v * 3, v * 3 + 3), i * 3));
      return out;
    };
    const pickMarks = (coarse: Float32Array): Float32Array => {
      const out = new Float32Array(markIds.length * 3);
      markIds.forEach((v, i) => out.set(coarse.subarray(v * 3, v * 3 + 3), i * 3));
      return out;
    };
    const combine = (r: Recipe): Float32Array => {
      const acc = new Float32Array(data.vertexCount * 3);
      for (const [name, share] of Object.entries(r)) {
        const t = data.targets.get(name);
        if (!t) continue;
        for (let i = 0; i < acc.length; i++) acc[i]! += share * t.delta[i]!;
      }
      return acc;
    };
    const fineDelta: Prepared['fineDelta'] = [];
    const markDelta: Prepared['markDelta'] = [];
    const touches: Array<Set<MeasureKey>> = [];
    for (const u of unknowns) {
      const plus = combine(u.plus);
      const minus = combine(u.minus);
      const fp = pickFine(fineOf(plus));
      const fm = pickFine(fineOf(minus));
      fineDelta.push({ plus: fp, minus: fm });
      markDelta.push({ plus: pickMarks(plus), minus: pickMarks(minus) });
      // a slice measurement moves if the band's own vertices move, or if the landmark that sets its height does
      const set = new Set<MeasureKey>(['shoulder', 'sleeve', 'backLength', 'legLength', 'height']);
      for (const k of SLICE_KEYS) {
        const b = bands[k];
        let moved = false;
        for (let i = 0; i < b.length && !moved; i++) {
          const v = b[i]! * 3;
          moved = Math.abs(fp[v]!) + Math.abs(fp[v + 1]!) + Math.abs(fp[v + 2]!) + Math.abs(fm[v]!) + Math.abs(fm[v + 1]!) + Math.abs(fm[v + 2]!) > 1e-5;
        }
        if (moved) set.add(k);
      }
      touches.push(set);
    }
    this.prep = {
      unknowns,
      fineIds,
      fineBase: pickFine(fineBaseAll),
      fineDelta,
      bands,
      slot,
      markIds,
      markBase: pickMarks(base),
      markDelta,
      touches,
      unitGain: new Float64Array(unknowns.length),
      calibration: { shoulder: 1, sleeve: 1, backLength: 1, legLength: 1 },
    };
    // calibrate the lengths on the base body (see LENGTH_ANCHORS)
    const zero = new Float64Array(unknowns.length + 1);
    const raw = this.rawMeasure(this.state(zero));
    this.baseHeight = raw.height;
    const anchors = data.sex === 'unspecified' ? null : LENGTH_ANCHORS[data.sex];
    for (const k of LENGTH_KEYS) {
      const anchorAt = (a: { height: number } & Record<LengthKey, number>): number => a[k] + LENGTH_PER_CM[k] * (raw.height - a.height);
      const want = anchors ? anchorAt(anchors) : (anchorAt(LENGTH_ANCHORS.female) + anchorAt(LENGTH_ANCHORS.male)) / 2;
      this.prep.calibration[k] = want / raw[k];
    }
    // how much each unknown changes the body: area-weighted RMS displacement over the whole surface per unit amount
    const area = vertexAreas(data);
    let areaSum = 0;
    for (const a of area) areaSum += a;
    const rms = (d: Float32Array): number => {
      let acc = 0;
      for (let v = 0; v < area.length; v++) acc += area[v]! * (d[v * 3]! ** 2 + d[v * 3 + 1]! ** 2 + d[v * 3 + 2]! ** 2);
      return Math.sqrt(acc / areaSum);
    };
    unknowns.forEach((u, j) => {
      this.prep.unitGain[j] = Math.max((rms(combine(u.plus)) + rms(combine(u.minus))) / 2, 1e-3);
    });
    this.scaleGain = rms(base);
  }
}

/**
 * Weight of a missed measurement against the priors, per cm squared. The priors' stiffness is a cost times a squared
 * RMS surface displacement (cm), so this makes a 0.1 mm miss cost about what moving a cheap target 1 cm would: every
 * measurement that can be met is met to well under the tolerance, and slider values that cannot all be met at once
 * (a height shorter than the back and leg lengths asked) are met as nearly as the targets' ranges allow, instead of
 * throwing the body to its limits for a millimetre.
 */
const MISS_WEIGHT = 300;

/**
 * When the lengths miss by more than CONFLICT_CM they cannot all be met together (a height shorter than the back and
 * the legs asked), and the body is solved again with a length's miss weighing LENGTH_SHARE of a girth's: then the
 * lengths give, not the girths the garment is fitted to.
 */
const CONFLICT_CM = 0.3;
const LENGTH_SHARE = 0.05;

/** Measurements that are lengths: their Jacobian rows keep only the unknowns that really move them. */
const LENGTH_ROWS = new Set<MeasureKey>(['shoulder', 'sleeve', 'backLength', 'legLength', 'height']);

/**
 * Drop the faint couplings from the length rows (a waist target nudging the nape by half a millimetre). They are real
 * but tiny, and a solver that sees them uses them as levers when the lengths conflict. The true measurements still
 * include them, so the next iteration corrects whatever they move.
 */
function sparsify(J: Float64Array, keys: readonly MeasureKey[], n: number): Float64Array {
  keys.forEach((key, i) => {
    if (!LENGTH_ROWS.has(key)) return;
    let max = 0;
    for (let j = 0; j < n - 1; j++) max = Math.max(max, Math.abs(J[i * n + j]!));
    for (let j = 0; j < n - 1; j++) if (Math.abs(J[i * n + j]!) < 0.15 * max) J[i * n + j] = 0;
  });
  return J;
}

/**
 * One damped Gauss-Newton (Levenberg-Marquardt) step of
 *   min  sum_i w_i r_i(x)^2 + sum_j c_j (x_j - prior_j)^2,   lo <= x <= hi,
 * the bounds kept by an active set: an unknown that would leave its range is held at its limit and the step solved
 * again without it.
 */
function dampedStep(
  J: Float64Array,
  w: Float64Array,
  c: Float64Array,
  priors: Float64Array,
  x: Float64Array,
  r: Float64Array,
  n: number,
  k: number,
  damping: number,
  unknowns: UnknownDef[],
): Float64Array {
  const H = new Float64Array(n * n);
  const g = new Float64Array(n);
  for (let a = 0; a < n; a++) {
    let ga = c[a]! * (x[a]! - priors[a]!);
    for (let i = 0; i < k; i++) ga += w[i]! * J[i * n + a]! * r[i]!;
    g[a] = ga;
    for (let b = a; b < n; b++) {
      let acc = 0;
      for (let i = 0; i < k; i++) acc += w[i]! * J[i * n + a]! * J[i * n + b]!;
      H[a * n + b] = H[b * n + a] = acc;
    }
    H[a * n + a]! += c[a]!;
  }
  for (let a = 0; a < n; a++) H[a * n + a]! *= 1 + damping;

  const held = new Uint8Array(n);
  const out = Float64Array.from(x);
  for (let round = 0; round <= n; round++) {
    const free: number[] = [];
    for (let j = 0; j < n; j++) if (!held[j]) free.push(j);
    const m = free.length;
    const A = new Float64Array(m * m);
    const rhs = new Float64Array(m);
    free.forEach((a, ia) => {
      let acc = -g[a]!;
      for (let b = 0; b < n; b++) if (held[b]) acc -= H[a * n + b]! * (out[b]! - x[b]!);
      rhs[ia] = acc;
      free.forEach((b, ib) => (A[ia * m + ib] = H[a * n + b]!));
    });
    const d = solveDense(A, rhs, m);
    let clamped = false;
    free.forEach((j, i) => {
      const v = x[j]! + d[i]!;
      const cl = clampUnknown(unknowns[j], v);
      out[j] = cl;
      if (cl !== v) {
        held[j] = 1;
        clamped = true;
      }
    });
    if (!clamped) break;
  }
  return out;
}

// --- helpers --------------------------------------------------------------------------------------------------------

/** A third of the area of the faces round each vertex (so the dense face and hands do not count extra). */
function vertexAreas(data: MorphData): Float64Array {
  const out = new Float64Array(data.vertexCount);
  const p = data.base;
  let k = 0;
  for (let f = 0; f < data.faceSizes.length; f++) {
    const n = data.faceSizes[f]!;
    const ids = Array.from({ length: n }, (_, i) => data.faceIndices[k + i]!);
    k += n;
    let area = 0;
    for (let i = 1; i < n - 1; i++) {
      const a = ids[0]! * 3;
      const b = ids[i]! * 3;
      const c = ids[i + 1]! * 3;
      const c3 = cross3(
        [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!],
        [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!],
      );
      area += Math.hypot(...c3) / 2;
    }
    for (const v of ids) out[v]! += area / n;
  }
  return out;
}

function recipeExists(data: MorphData, r: Recipe): boolean {
  return Object.keys(r).some((name) => data.targets.has(name));
}

function clampUnknown(u: UnknownDef | undefined, v: number): number {
  if (!u) return Math.max(-0.5, Math.min(0.5, v)); // the scale's log
  return Math.max(u.lo, Math.min(u.hi, v));
}

function maxAbs(r: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < r.length; i++) m = Math.max(m, Math.abs(r[i]!));
  return m;
}

function centroid(p: ArrayLike<number>, ids: readonly number[]): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const v of ids) {
    x += p[v * 3]!;
    y += p[v * 3 + 1]!;
    z += p[v * 3 + 2]!;
  }
  return [x / ids.length, y / ids.length, z / ids.length];
}

export function sub3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
}

function dist3(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
}

export function normalise(v: readonly number[]): [number, number, number] {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!) || 1;
  return [v[0]! / l, v[1]! / l, v[2]! / l];
}

/** Gaussian elimination with partial pivoting, for the small k x k systems of the solver. */
function solveDense(M: Float64Array, b: Float64Array, k: number): Float64Array {
  const A = Float64Array.from(M);
  const x = Float64Array.from(b);
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r * k + c]!) > Math.abs(A[piv * k + c]!)) piv = r;
    if (piv !== c) {
      for (let j = 0; j < k; j++) [A[c * k + j], A[piv * k + j]] = [A[piv * k + j]!, A[c * k + j]!];
      [x[c], x[piv]] = [x[piv]!, x[c]!];
    }
    const d = A[c * k + c]!;
    if (Math.abs(d) < 1e-14) continue;
    for (let r = c + 1; r < k; r++) {
      const f = A[r * k + c]! / d;
      if (f === 0) continue;
      for (let j = c; j < k; j++) A[r * k + j]! -= f * A[c * k + j]!;
      x[r]! -= f * x[c]!;
    }
  }
  for (let c = k - 1; c >= 0; c--) {
    let acc = x[c]!;
    for (let j = c + 1; j < k; j++) acc -= A[c * k + j]! * x[j]!;
    const d = A[c * k + c]!;
    x[c] = Math.abs(d) < 1e-14 ? 0 : acc / d;
  }
  return x;
}

export type P2 = [number, number];

/** Points where the triangles' edges cross the plane through `point` with normal `n`, in the plane's (u, v) frame. */
export function slicePoints(
  fine: ArrayLike<number>,
  tris: ArrayLike<number>,
  point: readonly number[],
  n: readonly number[],
  u: readonly number[],
  v: readonly number[],
  out: P2[] = [],
): P2[] {
  const idx = (i: number): number => i * 3;
  const d = (i: number): number =>
    (fine[idx(i)]! - point[0]!) * n[0]! + (fine[idx(i) + 1]! - point[1]!) * n[1]! + (fine[idx(i) + 2]! - point[2]!) * n[2]!;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t]!;
    const b = tris[t + 1]!;
    const c = tris[t + 2]!;
    const da = d(a);
    const db = d(b);
    const dc = d(c);
    for (const [p, q, dp, dq] of [
      [a, b, da, db],
      [b, c, db, dc],
      [c, a, dc, da],
    ] as const) {
      if ((dp < 0 && dq >= 0) || (dp >= 0 && dq < 0)) {
        const s = dp / (dp - dq);
        const x = fine[idx(p)]! + s * (fine[idx(q)]! - fine[idx(p)]!) - point[0]!;
        const y = fine[idx(p) + 1]! + s * (fine[idx(q) + 1]! - fine[idx(p) + 1]!) - point[1]!;
        const z = fine[idx(p) + 2]! + s * (fine[idx(q) + 2]! - fine[idx(p) + 2]!) - point[2]!;
        out.push([x * u[0]! + y * u[1]! + z * u[2]!, x * v[0]! + y * v[1]! + z * v[2]!]);
      }
    }
  }
  return out;
}

export function convexHull2(points: P2[]): P2[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: P2, a: P2, b: P2): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: P2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

export function perimeter2(hull: P2[]): number {
  let sum = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    sum += Math.hypot(a[0] - b[0], a[1] - b[1]);
  }
  return sum;
}

export function cross3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
}
