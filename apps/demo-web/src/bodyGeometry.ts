/**
 * PLACEHOLDER MANNEQUIN GEOMETRY (pure maths, no WebGL).
 *
 * The body is a set of "lofts": a stack of elliptical cross-sections along the vertical axis. Each key
 * section is defined by a girth in cm, so the chest/waist/hip/thigh sliders set the circumference at
 * those heights *exactly* (see bodyGeometry.test.ts). Girth is interpolated smoothly between key sections.
 *
 * This is a stand-in until a Blender-made, calibrated mannequin (glTF morph targets) replaces it. Proportions
 * are rough anthropometric fractions of body height, not fitted to any dataset. Units: cm.
 */

export interface BodyParams {
  /** Which sculpted base shape the mannequin takes (see bodyModel.ts). 'unspecified' is a blend of the two. */
  sex?: 'female' | 'male' | 'unspecified';
  heightCm: number;
  chest: number;
  waist: number;
  hip: number;
  thigh: number;
  /** Shoulder width, cm: the width of the shoulder ring. Default: derived from the chest. */
  shoulder?: number;
  /** Arm length, cm: shoulder pivot to wrist. Default: 0.335 x height. */
  sleeve?: number;
  /** Back length, cm: base of the neck to the waist. Default: the layout's own proportion of height. */
  backLength?: number;
  /** Leg length, cm: waist to ankle. Default: the layout's own proportion of height. */
  legLength?: number;
  /** Fine shape controls, like a character creator's (see BodyShape). Absent: the sculpt as it is. */
  shape?: BodyShape;
  /** Sizes of parts that are not in any size chart, cm of girth (see BodyParts). Absent: they follow the build. */
  parts?: BodyParts;
}

/**
 * Shape controls: each -1..1, 0 = as sculpted. They move girth between parts of the body and never change a girth
 * slider's value: the chest, waist and hip stay exactly what the sliders say (see bodyRegions.ts).
 */
export interface BodyShape {
  /** -1 soft, +1 muscular (the blend-shape body only). */
  muscle?: number;
  /** How much of the waist the belly carries rather than the sides: -1 flat, +1 round (the blend-shape body only). */
  belly?: number;
  /** How much of the chest girth the breasts carry rather than the ribs and back: -1 a broad frame, +1 all bust. */
  bustFullness?: number;
  /** -1 lifted and round, +1 low and hanging. */
  bustDrop?: number;
  /** Where the belly is fullest: -1 high (above the navel), +1 low (the ring mannequin only). */
  bellyHeight?: number;
  /** How the hips' girth is shared between the sides and the seat: -1 all side, +1 a full seat. */
  seat?: number;
}

/** Look-only sizes (the fit engine has no zone for them), cm of girth. Absent: they follow the build. */
export interface BodyParts {
  upperArm?: number;
  neck?: number;
  calf?: number;
}

/** One cross-section: girth (cm) and width:depth aspect ratio of the ellipse. */
export interface Section {
  y: number;
  girth: number;
  aspect: number;
}

export interface LoftMesh {
  /** xyz triplets, cm. */
  positions: Float32Array;
  indices: Uint32Array;
  /** Per-vertex y (cm), used for colouring by body zone. */
  ys: Float32Array;
  /** Number of vertices around each ring. */
  radial: number;
}

// --- ellipse helpers ---------------------------------------------------------------------------------------

/** Ramanujan's approximation of an ellipse perimeter (error < 0.01% for the aspect ratios used here). */
export function ellipsePerimeter(a: number, b: number): number {
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
}

/** Semi-axes of the ellipse with the given perimeter and width:depth ratio. a = half-width (x), b = half-depth (z). */
export function ellipseSemiAxes(girth: number, aspect: number): { a: number; b: number } {
  const k = 3 * (aspect + 1) - Math.sqrt((3 * aspect + 1) * (aspect + 3));
  const b = girth / (Math.PI * k);
  return { a: aspect * b, b };
}

// --- smooth, overshoot-free interpolation (PCHIP) ---------------------------------------------------------

export function makeInterpolator(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length;
  if (n === 0) throw new Error('makeInterpolator needs at least one point');
  if (n === 1) return () => ys[0]!;

  const h: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    h[i] = xs[i + 1]! - xs[i]!;
    d[i] = (ys[i + 1]! - ys[i]!) / h[i]!;
  }

  const m: number[] = new Array<number>(n).fill(0);
  if (n === 2) {
    m[0] = m[1] = d[0]!;
  } else {
    const endSlope = (h0: number, h1: number, d0: number, d1: number): number => {
      let s = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
      if (Math.sign(s) !== Math.sign(d0)) s = 0;
      else if (Math.sign(d0) !== Math.sign(d1) && Math.abs(s) > 3 * Math.abs(d0)) s = 3 * d0;
      return s;
    };
    m[0] = endSlope(h[0]!, h[1]!, d[0]!, d[1]!);
    m[n - 1] = endSlope(h[n - 2]!, h[n - 3]!, d[n - 2]!, d[n - 3]!);
    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1]! * d[i]! <= 0) {
        m[i] = 0; // local extremum: keep it flat so the curve never overshoots the key value
      } else {
        const w1 = 2 * h[i]! + h[i - 1]!;
        const w2 = h[i]! + 2 * h[i - 1]!;
        m[i] = (w1 + w2) / (w1 / d[i - 1]! + w2 / d[i]!);
      }
    }
  }

  return (x: number): number => {
    if (x <= xs[0]!) return ys[0]!;
    if (x >= xs[n - 1]!) return ys[n - 1]!;
    let i = 0;
    while (x > xs[i + 1]!) i++;
    const t = (x - xs[i]!) / h[i]!;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * ys[i]! +
      (t3 - 2 * t2 + t) * h[i]! * m[i]! +
      (-2 * t3 + 3 * t2) * ys[i + 1]! +
      (t3 - t2) * h[i]! * m[i + 1]!
    );
  };
}

// --- body layout (fractions of standing height) ------------------------------------------------------------

/** Heights as a fraction of body height. Rough anthropometric proportions. */
export const H = {
  headCenter: 0.935,
  neckTop: 0.9,
  neckBase: 0.85,
  shoulder: 0.82,
  chest: 0.72,
  underbust: 0.68,
  waist: 0.62,
  hip: 0.52,
  crotch: 0.47,
  thigh: 0.44,
  knee: 0.285,
  calf: 0.2,
  ankle: 0.06,
} as const;

/**
 * Cm height of a layout landmark `f` (a fraction of body height, see H), after stretching the body to the
 * requested leg and back length. Piecewise linear and monotonic:
 *   floor..ankle   unchanged (feet)
 *   ankle..waist   stretched to `legLength`
 *   waist..neck    stretched to `backLength`
 *   above the neck moved up or down as a rigid piece (head and neck keep their size)
 * With neither length given this is exactly `f * heightCm`. A longer leg or back makes the figure taller than
 * `heightCm`, like the girth sliders it is a measurement, not a proportion of height.
 */
export function layoutY(p: BodyParams, f: number): number {
  const L = p.heightCm;
  if (p.legLength === undefined && p.backLength === undefined) return f * L;
  const legLen = p.legLength ?? (H.waist - H.ankle) * L;
  const backLen = p.backLength ?? (H.neckBase - H.waist) * L;
  const waistY = H.ankle * L + legLen;
  const neckY = waistY + backLen;
  if (f <= H.ankle) return f * L;
  if (f <= H.waist) return H.ankle * L + ((f - H.ankle) / (H.waist - H.ankle)) * legLen;
  if (f <= H.neckBase) return waistY + ((f - H.waist) / (H.neckBase - H.waist)) * backLen;
  return neckY + (f - H.neckBase) * L;
}

/** Top of the head, cm: equals `heightCm` unless a leg or back length stretches the body (see layoutY). */
export function figureTop(p: BodyParams): number {
  return layoutY(p, 0.935) + 0.065 * p.heightCm; // the head is an ellipsoid with half-height 0.065 x height
}

/**
 * The zone each slider controls, as a centre height (fraction of H) and spread, for colouring.
 * Garment length has no band: the mannequin has no hem to colour (back and leg length are not modelled).
 */
export const ZONE_BANDS = {
  torso: [
    { zone: 'chest', center: H.chest, sigma: 0.045 },
    { zone: 'waist', center: H.waist, sigma: 0.035 },
    { zone: 'hip', center: H.hip, sigma: 0.04 },
    { zone: 'shoulder', center: H.shoulder, sigma: 0.025 },
  ],
  leg: [{ zone: 'thigh', center: 0.42, sigma: 0.07 }],
} as const;

export const SHOULDER_ASPECT = 2.4;

/** The arm's pivot sits this far inside the outer edge of the shoulder ring, cm. */
export const ARM_PIVOT_INSET = 2.5;

/** Girth of the shoulder ring. With an explicit shoulder width, that width is the ring's full width. */
function shoulderGirth(p: BodyParams): number {
  if (p.shoulder === undefined) return p.chest * 1.02 + 4;
  const halfWidth = p.shoulder / 2;
  return ellipsePerimeter(halfWidth, halfWidth / SHOULDER_ASPECT);
}

export function torsoSections(p: BodyParams): Section[] {
  const y = (f: number): number => layoutY(p, f);
  return [
    { y: y(0.455), girth: p.hip * 0.8, aspect: 1.3 },
    { y: y(H.crotch), girth: p.hip * 0.97, aspect: 1.35 },
    { y: y(H.hip), girth: p.hip, aspect: 1.4 },
    { y: y(H.waist), girth: p.waist, aspect: 1.3 },
    { y: y(H.underbust), girth: p.chest * 0.94, aspect: 1.4 },
    { y: y(H.chest), girth: p.chest, aspect: 1.4 },
    { y: y(H.shoulder), girth: shoulderGirth(p), aspect: SHOULDER_ASPECT },
    { y: y(H.neckBase), girth: p.chest * 0.44, aspect: 1.15 },
  ];
}

export function neckSections(p: BodyParams): Section[] {
  return [
    { y: layoutY(p, 0.83), girth: p.chest * 0.42, aspect: 1.1 },
    { y: layoutY(p, H.neckTop), girth: p.chest * 0.38, aspect: 1.1 },
  ];
}

/** One leg, centred on its own axis (x = 0); position it with legOffsetX(). */
export function legSections(p: BodyParams): Section[] {
  const y = (f: number): number => layoutY(p, f);
  return [
    { y: y(0.045), girth: p.thigh * 0.4, aspect: 1.0 },
    { y: y(H.ankle), girth: p.thigh * 0.42, aspect: 1.0 },
    { y: y(H.calf), girth: p.thigh * 0.69, aspect: 1.0 },
    { y: y(H.knee), girth: p.thigh * 0.66, aspect: 1.0 },
    { y: y(0.36), girth: p.thigh * 0.85, aspect: 1.0 },
    { y: y(H.thigh), girth: p.thigh, aspect: 1.0 },
    { y: y(0.5), girth: p.thigh * 0.95, aspect: 1.0 },
    // tapers off inside the torso so the top cap of the leg is never visible
    { y: y(0.56), girth: p.thigh * 0.6, aspect: 1.0 },
  ];
}

const DEFAULT_ARM_FRACTION = 0.335;

/** Distance from the shoulder pivot to the wrist, cm. */
export function armLength(p: BodyParams): number {
  return p.sleeve ?? DEFAULT_ARM_FRACTION * p.heightCm;
}

/** Arm hanging straight down from the shoulder pivot (y = 0 at the pivot, negative downwards). */
export function armSections(p: BodyParams): Section[] {
  const L = p.heightCm;
  // Stretch the arm lengthwise to the requested length; girths do not change. The wrist ends at -armLength.
  const k = armLength(p) / (DEFAULT_ARM_FRACTION * L);
  return [
    { y: -0.335 * L * k, girth: p.chest * 0.17, aspect: 1.0 },
    { y: -0.22 * L * k, girth: p.chest * 0.27, aspect: 1.0 },
    { y: -0.186 * L * k, girth: p.chest * 0.26, aspect: 1.0 },
    { y: -0.09 * L * k, girth: p.chest * 0.31, aspect: 1.0 },
    { y: 0.012 * L * k, girth: p.chest * 0.3, aspect: 1.0 },
  ];
}

/** Colour band covering the whole arm, for the sleeve verdict (arm vertices use y relative to the pivot). */
export function sleeveBand(p: BodyParams): { zone: string; center: number; sigma: number } {
  const fraction = armLength(p) / p.heightCm;
  return { zone: 'sleeve', center: -fraction / 2, sigma: fraction };
}

/** Half of the widest torso section (the shoulders), cm. */
export function shoulderHalfWidth(p: BodyParams): number {
  const s = torsoSections(p).find((sec) => sec.aspect === SHOULDER_ASPECT)!;
  return ellipseSemiAxes(s.girth, s.aspect).a;
}

/** Distance of each leg's axis from the body centreline: legs sit side by side and never overlap. */
export function legOffsetX(p: BodyParams): number {
  const hipHalfWidth = ellipseSemiAxes(p.hip, 1.4).a;
  const thighRadius = p.thigh / (2 * Math.PI);
  return Math.max(0.52 * hipHalfWidth, thighRadius + 0.5);
}

/** Arms swing outward a little more on wider hips so they never clip into the body. */
export function armAngleRad(p: BodyParams): number {
  const deg = 10 + Math.max(0, p.hip - 100) * 0.25;
  return (deg * Math.PI) / 180;
}

// --- loft -> triangle mesh ----------------------------------------------------------------------------------

export interface LoftOptions {
  radial?: number;
  /** Target spacing between rings, cm. Rings are always placed exactly at every key section. */
  ringSpacing?: number;
}

/** Heights at which to place rings: every key section, plus evenly spaced rings in between. */
function ringHeights(keyYs: number[], spacing: number): number[] {
  const out: number[] = [keyYs[0]!];
  for (let i = 1; i < keyYs.length; i++) {
    const y0 = keyYs[i - 1]!;
    const y1 = keyYs[i]!;
    const steps = Math.max(1, Math.ceil((y1 - y0) / spacing));
    for (let s = 1; s <= steps; s++) out.push(y0 + ((y1 - y0) * s) / steps);
  }
  return out;
}

/** Interpolated girth at height y (exact at key sections). Exposed for tests and calibration. */
export function girthAt(sections: Section[], y: number): number {
  const sorted = [...sections].sort((a, b) => a.y - b.y);
  return makeInterpolator(sorted.map((s) => s.y), sorted.map((s) => s.girth))(y);
}

export function buildLoft(sections: Section[], options: LoftOptions = {}): LoftMesh {
  const radial = options.radial ?? 48;
  const spacing = options.ringSpacing ?? 2.5;
  const sorted = [...sections].sort((a, b) => a.y - b.y);
  const girthOf = makeInterpolator(sorted.map((s) => s.y), sorted.map((s) => s.girth));
  const aspectOf = makeInterpolator(sorted.map((s) => s.y), sorted.map((s) => s.aspect));

  const heights = ringHeights(sorted.map((s) => s.y), spacing);
  const ringCount = heights.length;
  const vertexCount = ringCount * radial + 2; // + bottom and top cap centres
  const positions = new Float32Array(vertexCount * 3);
  const ys = new Float32Array(vertexCount);

  heights.forEach((y, r) => {
    const { a, b } = ellipseSemiAxes(girthOf(y), aspectOf(y));
    for (let k = 0; k < radial; k++) {
      const theta = (k / radial) * Math.PI * 2;
      const v = r * radial + k;
      positions[v * 3] = a * Math.cos(theta);
      positions[v * 3 + 1] = y;
      positions[v * 3 + 2] = b * Math.sin(theta);
      ys[v] = y;
    }
  });

  const bottomCentre = ringCount * radial;
  const topCentre = bottomCentre + 1;
  positions.set([0, heights[0]!, 0], bottomCentre * 3);
  positions.set([0, heights[ringCount - 1]!, 0], topCentre * 3);
  ys[bottomCentre] = heights[0]!;
  ys[topCentre] = heights[ringCount - 1]!;

  const indices: number[] = [];
  for (let r = 0; r < ringCount - 1; r++) {
    for (let k = 0; k < radial; k++) {
      const k2 = (k + 1) % radial;
      const a0 = r * radial + k;
      const a1 = r * radial + k2;
      const b0 = (r + 1) * radial + k;
      const b1 = (r + 1) * radial + k2;
      indices.push(a0, b0, a1, a1, b0, b1);
    }
  }
  for (let k = 0; k < radial; k++) {
    const k2 = (k + 1) % radial;
    indices.push(bottomCentre, k, k2); // bottom cap
    indices.push(topCentre, (ringCount - 1) * radial + k2, (ringCount - 1) * radial + k); // top cap
  }

  return { positions, indices: Uint32Array.from(indices), ys, radial };
}

/** Polygon perimeter (cm) of the ring whose height is closest to y. Used to verify slider -> cm calibration. */
export function ringPerimeterAt(mesh: LoftMesh, y: number): number {
  const { positions, ys, radial } = mesh;
  const ringCount = (ys.length - 2) / radial;
  let best = 0;
  let bestDist = Infinity;
  for (let r = 0; r < ringCount; r++) {
    const dist = Math.abs(ys[r * radial]! - y);
    if (dist < bestDist) {
      bestDist = dist;
      best = r;
    }
  }
  let perimeter = 0;
  for (let k = 0; k < radial; k++) {
    const i = (best * radial + k) * 3;
    const j = (best * radial + ((k + 1) % radial)) * 3;
    perimeter += Math.hypot(
      positions[i]! - positions[j]!,
      positions[i + 1]! - positions[j + 1]!,
      positions[i + 2]! - positions[j + 2]!,
    );
  }
  return perimeter;
}

// --- zone colouring -----------------------------------------------------------------------------------------

export type RGB = [number, number, number];
export const NEUTRAL: RGB = [0.81, 0.78, 0.75];
export const VERDICT_COLOR: Record<'tight' | 'fit' | 'loose', RGB> = {
  tight: [0.9, 0.33, 0.29],
  fit: [0.25, 0.7, 0.5],
  loose: [0.29, 0.56, 0.9],
};

export interface Band {
  zone: string;
  center: number;
  sigma: number;
}

/**
 * ZONE_BANDS moved to where the stretched body (see layoutY) actually has those zones: each centre follows its
 * landmark and each spread is scaled by how much the body is stretched there. Identical to ZONE_BANDS when no
 * leg or back length is given.
 */
export function zoneBandsFor(p: BodyParams): { torso: Band[]; leg: Band[] } {
  if (p.legLength === undefined && p.backLength === undefined) {
    return { torso: [...ZONE_BANDS.torso], leg: [...ZONE_BANDS.leg] }; // not stretched: exactly the base bands
  }
  const e = 0.01;
  const warp = (b: Band): Band => {
    const scale = (layoutY(p, b.center + e) - layoutY(p, b.center - e)) / (2 * e * p.heightCm);
    return { zone: b.zone, center: layoutY(p, b.center) / p.heightCm, sigma: b.sigma * scale };
  };
  return { torso: ZONE_BANDS.torso.map(warp), leg: ZONE_BANDS.leg.map(warp) };
}

/**
 * Colour for a vertex at height y: neutral, blended toward the colour of each coloured zone by a Gaussian
 * falloff around that zone's centre height.
 */
export function zoneColorAt(
  y: number,
  heightCm: number,
  bands: readonly Band[],
  verdicts: Partial<Record<string, 'tight' | 'fit' | 'loose'>>,
): RGB {
  let total = 0;
  const acc: RGB = [0, 0, 0];
  for (const band of bands) {
    const verdict = verdicts[band.zone];
    if (!verdict) continue;
    const dz = (y / heightCm - band.center) / band.sigma;
    const w = Math.exp(-dz * dz);
    const c = VERDICT_COLOR[verdict];
    acc[0] += w * c[0];
    acc[1] += w * c[1];
    acc[2] += w * c[2];
    total += w;
  }
  if (total < 1e-6) return NEUTRAL;
  const coverage = Math.min(1, total);
  return [
    NEUTRAL[0] * (1 - coverage) + (acc[0] / total) * coverage,
    NEUTRAL[1] * (1 - coverage) + (acc[1] / total) * coverage,
    NEUTRAL[2] * (1 - coverage) + (acc[2] / total) * coverage,
  ];
}
