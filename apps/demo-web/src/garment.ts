/**
 * TOP GARMENT SHELL (pure maths, no WebGL).
 *
 * A garment is not a photo pasted on the body. It is a shell built from the size chart, the way the mannequin
 * is built from the sliders: at the chest, waist and hip its circumference is the chart's garment girth (a flat
 * width is doubled, as the fit engine does), its shoulders are as wide as the chart says, its hem hangs the
 * charted length below the base of the neck, and its sleeves reach the charted length. A loose size therefore
 * *looks* loose and a long sleeve *looks* long, consistent with the verdicts the engine reports.
 *
 * The garment's photo (front and back) only supplies colour and print. The front panel of the flat garment
 * wraps around the front half of the shell, the back panel around the back half (see buildShellHalf).
 *
 * Where the garment would be tighter than the body it hugs the body instead of cutting into it. Sleeve width,
 * the short-sleeve length and the fabric thickness are not in any size chart, so they are assumptions (below).
 *
 * Tops only. Units: cm, in the mannequin's body coordinates (see bodyGeometry.ts).
 */
import type { SizeChart, SizeChartEntry } from '@fitting-room/fit-engine';
import {
  ARM_PIVOT_INSET,
  H,
  SHOULDER_ASPECT,
  armLength,
  armSections,
  ellipsePerimeter,
  ellipseSemiAxes,
  layoutY,
  legOffsetX,
  legSections,
  makeInterpolator,
  shoulderHalfWidth,
  torsoSections,
  type BodyParams,
  type Section,
} from './bodyGeometry';

// --- assumptions: not in any size chart -------------------------------------------------------------------

/** Gap kept between skin and fabric where the garment is as tight as the body, cm. */
export const FABRIC = 0.4;
/** A short sleeve ends this fraction of the arm length below the shoulder. */
export const SHORT_SLEEVE_FRACTION = 0.32;
/** Garment length when the chart gives none: back length plus this, cm (the middle of the engine's top range). */
export const DEFAULT_LENGTH_OVER_BACK = 26;
/** The hem is never placed below this fraction of body height: lower, the legs would poke through the shell. */
export const LOWEST_HEM = 0.4;
/** A long sleeve may end this far beyond the wrist, cm. */
const MAX_CUFF_PAST_WRIST = 4;

export interface GarmentSpec {
  /** Garment girths, cm. A flat width from the chart is already doubled. */
  chest: number;
  /** Absent: the garment hangs straight, as wide at the waist as at the chest. */
  waist?: number;
  /** Absent: as wide at the hip as at the waist. */
  hip?: number;
  /** Seam to seam, cm. Absent: 1 cm wider than the body's shoulders. */
  shoulder?: number;
  /** Base of the neck to the hem, cm. Absent: back length + DEFAULT_LENGTH_OVER_BACK. */
  length?: number;
  /** Shoulder seam to cuff, cm. Absent: a short sleeve. */
  sleeveLength?: number;
}

type GirthKey = 'chest' | 'waist' | 'hip';

/**
 * The garment spec for one size of a size chart, or null when this prototype cannot draw it (not a top, or no
 * chest). The sleeve length is used only for long-sleeved charts, as in the fit engine.
 */
export function garmentSpecFromChart(chart: SizeChart, entry: SizeChartEntry): GarmentSpec | null {
  if (chart.category !== 'top') return null;
  const girth = (zone: GirthKey): number | undefined => {
    const v = entry[zone];
    if (v === undefined) return undefined;
    const basis = chart.basisByZone?.[zone] ?? chart.basis ?? 'flat';
    return basis === 'girth' ? v : v * 2;
  };
  const chest = girth('chest');
  if (chest === undefined) return null;
  const spec: GarmentSpec = { chest };
  const waist = girth('waist');
  const hip = girth('hip');
  if (waist !== undefined) spec.waist = waist;
  if (hip !== undefined) spec.hip = hip;
  if (entry.shoulder !== undefined) spec.shoulder = entry.shoulder;
  if (entry.length !== undefined) spec.length = entry.length;
  if (chart.sleeveStyle === 'long' && entry.sleeve !== undefined) spec.sleeveLength = entry.sleeve;
  return spec;
}

// --- body surface the shell must stay outside of -----------------------------------------------------------

function interpolators(sections: Section[]): { girth: (y: number) => number; aspect: (y: number) => number } {
  const s = [...sections].sort((a, b) => a.y - b.y);
  const ys = s.map((x) => x.y);
  return { girth: makeInterpolator(ys, s.map((x) => x.girth)), aspect: makeInterpolator(ys, s.map((x) => x.aspect)) };
}

/** Half-width and half-depth of the body (torso, and the legs below the crotch) at height y. */
function makeBodyAxes(p: BodyParams): (y: number) => { a: number; b: number } {
  const torso = interpolators(torsoSections(p));
  const leg = interpolators(legSections(p));
  const crotchY = layoutY(p, H.crotch);
  const offset = legOffsetX(p);
  return (y) => {
    let { a, b } = ellipseSemiAxes(torso.girth(y), torso.aspect(y));
    if (y < crotchY + 2) {
      const r = leg.girth(y) / (2 * Math.PI);
      a = Math.max(a, offset + r);
      b = Math.max(b, r);
    }
    return { a, b };
  };
}

// --- the shell ---------------------------------------------------------------------------------------------

export interface Ring {
  y: number;
  /** Half-width (x) and half-depth (z) of the shell here: the garment's own, or the body's plus FABRIC. */
  a: number;
  b: number;
  /** The garment's girth here, from the chart. The shell's own perimeter is larger where it hugs the body. */
  girth: number;
}

export interface TopFrame {
  neckY: number;
  hemY: number;
  /** Nominal garment length, cm: the base of the neck to the hem. The hem may be raised (LOWEST_HEM). */
  lengthCm: number;
  /** Widest flat width of the garment, cm. The texture covers this width. */
  texWidthCm: number;
  /** Flat width of the garment at the hem, cm. Used to scale the photo. */
  hemFlatWidthCm: number;
  /** Rings from the hem (first) up to the neck (last). */
  rings: Ring[];
}

export function defaultLength(p: BodyParams): number {
  const back = p.backLength ?? (H.neckBase - H.waist) * p.heightCm;
  return back + DEFAULT_LENGTH_OVER_BACK;
}

/** Garment girth by height: the chart's chest / waist / hip, the garment's shoulder width, a neck opening. */
function makeGirthFn(p: BodyParams, spec: GarmentSpec): (y: number) => number {
  const shoulderWidth = spec.shoulder ?? shoulderHalfWidth(p) * 2 + 1;
  const neck = torsoSections(p).find((s) => s.y === layoutY(p, H.neckBase));
  const waist = spec.waist ?? spec.chest;
  const hip = spec.hip ?? waist;
  const keys: Array<[number, number]> = [
    [layoutY(p, H.hip), hip],
    [layoutY(p, H.waist), waist],
    [layoutY(p, H.chest), spec.chest],
    [layoutY(p, H.shoulder), ellipsePerimeter(shoulderWidth / 2, shoulderWidth / 2 / SHOULDER_ASPECT)],
    [layoutY(p, H.neckBase), (neck?.girth ?? p.chest * 0.44) * 1.1],
  ];
  return makeInterpolator(keys.map((k) => k[0]), keys.map((k) => k[1]));
}

function ringHeights(keys: number[], spacing: number): number[] {
  const sorted = [...new Set(keys)].sort((a, b) => a - b);
  const out: number[] = [sorted[0]!];
  for (let i = 1; i < sorted.length; i++) {
    const y0 = sorted[i - 1]!;
    const y1 = sorted[i]!;
    const steps = Math.max(1, Math.ceil((y1 - y0) / spacing));
    for (let s = 1; s <= steps; s++) out.push(y0 + ((y1 - y0) * s) / steps);
  }
  return out;
}

export function topFrame(p: BodyParams, spec: GarmentSpec): TopFrame {
  const neckY = layoutY(p, H.neckBase);
  const lengthCm = spec.length ?? defaultLength(p);
  const hemY = Math.max(neckY - lengthCm, layoutY(p, LOWEST_HEM));
  const girthAt = makeGirthFn(p, spec);
  const torso = interpolators(torsoSections(p));
  const bodyAxes = makeBodyAxes(p);

  const keyYs = [hemY, layoutY(p, H.waist), layoutY(p, H.chest), layoutY(p, H.shoulder), neckY].filter(
    (y) => y >= hemY && y <= neckY,
  );
  const rings: Ring[] = ringHeights(keyYs, 2).map((y) => {
    const girth = girthAt(y);
    const own = ellipseSemiAxes(girth, torso.aspect(y)); // the garment's own ellipse, shaped like the body's
    const body = bodyAxes(y);
    return { y, a: Math.max(own.a, body.a + FABRIC), b: Math.max(own.b, body.b + FABRIC), girth };
  });

  return {
    neckY,
    hemY,
    lengthCm,
    texWidthCm: Math.max(...rings.map((r) => r.girth)) / 2,
    hemFlatWidthCm: girthAt(hemY) / 2,
    rings,
  };
}

export interface ShellMesh {
  positions: Float32Array;
  /** u across the panel (0.5 = the centre), v up it (1 = the base of the neck, 0 = the nominal hem). */
  uvs: Float32Array;
  indices: Uint32Array;
}

/** Segments across one half of a ring (the front panel or the back panel). */
export const SHELL_HALF_SEGMENTS = 40;

/**
 * One half of the shell: the front panel (z > 0) or the back panel (z < 0), from side seam to side seam.
 *
 * The photo is mapped by arc length, not by projecting it straight onto the body: the panel's flat width is
 * half the garment's girth, so the point a fraction s of the way from the centre to the side seam gets the
 * photo column the same fraction of the way from the photo's centre to the photo's edge. A front panel photographed
 * flat therefore wraps round the body exactly as the real panel does, however loose or tight the size.
 * The back panel is seen from behind, so its u runs the other way.
 */
export function buildShellHalf(frame: TopFrame, side: 'front' | 'back'): ShellMesh {
  const n = SHELL_HALF_SEGMENTS;
  const { rings } = frame;
  const perRing = n + 1;
  const positions = new Float32Array(rings.length * perRing * 3);
  const uvs = new Float32Array(rings.length * perRing * 2);
  const zSign = side === 'front' ? 1 : -1;
  const uSign = side === 'front' ? 1 : -1;

  rings.forEach((ring, r) => {
    const xs: number[] = [];
    const zs: number[] = [];
    for (let k = 0; k <= n; k++) {
      const phi = -Math.PI / 2 + (Math.PI * k) / n; // -90 deg (left seam) .. +90 deg (right seam)
      xs.push(ring.a * Math.sin(phi));
      zs.push(zSign * ring.b * Math.cos(phi));
    }
    const arc: number[] = [0];
    for (let k = 1; k <= n; k++) arc.push(arc[k - 1]! + Math.hypot(xs[k]! - xs[k - 1]!, zs[k]! - zs[k - 1]!));
    const total = arc[n]!;
    const halfPanel = ring.girth / 4; // half of the flat width: from the panel's centre to its edge
    const v = 1 - (frame.neckY - ring.y) / frame.lengthCm;
    for (let k = 0; k <= n; k++) {
      const i = r * perRing + k;
      positions.set([xs[k]!, ring.y, zs[k]!], i * 3);
      const sFrac = (arc[k]! - total / 2) / (total / 2); // -1 .. +1 across the panel
      uvs.set([0.5 + (uSign * sFrac * halfPanel) / frame.texWidthCm, v], i * 2);
    }
  });

  const indices: number[] = [];
  for (let r = 0; r < rings.length - 1; r++) {
    for (let k = 0; k < n; k++) {
      const a0 = r * perRing + k;
      const a1 = a0 + 1;
      const b0 = (r + 1) * perRing + k;
      const b1 = b0 + 1;
      // wound so that the faces look outwards (+z for the front panel, -z for the back panel)
      if (side === 'front') indices.push(a0, a1, b0, a1, b1, b0);
      else indices.push(a0, b0, a1, a1, b0, b1);
    }
  }
  return { positions, uvs, indices: Uint32Array.from(indices) };
}

// --- sleeves -----------------------------------------------------------------------------------------------

export interface TubeMesh {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface SleeveMesh extends TubeMesh {
  /** Height of the cuff in the arm's own coordinates (0 = the arm's pivot, negative = down), cm. */
  cuffY: number;
}

const SLEEVE_RADIAL = 32;

/** A circular tube along y, rings from the lowest up, open at the bottom (the cuff) and capped at the top. */
function buildTube(rings: Array<{ y: number; r: number }>): TubeMesh {
  const radial = SLEEVE_RADIAL;
  const positions = new Float32Array((rings.length * radial + 1) * 3);
  rings.forEach((ring, r) => {
    for (let k = 0; k < radial; k++) {
      const theta = (k / radial) * Math.PI * 2;
      positions.set([ring.r * Math.cos(theta), ring.y, ring.r * Math.sin(theta)], (r * radial + k) * 3);
    }
  });
  const top = rings.length * radial;
  positions.set([0, rings[rings.length - 1]!.y, 0], top * 3);

  const indices: number[] = [];
  for (let r = 0; r < rings.length - 1; r++) {
    for (let k = 0; k < radial; k++) {
      const k2 = (k + 1) % radial;
      const a0 = r * radial + k;
      const a1 = r * radial + k2;
      const b0 = (r + 1) * radial + k;
      const b1 = (r + 1) * radial + k2;
      indices.push(a0, b0, a1, a1, b0, b1);
    }
  }
  const last = (rings.length - 1) * radial;
  for (let k = 0; k < radial; k++) indices.push(top, last + ((k + 1) % radial), last + k);
  return { positions, indices: Uint32Array.from(indices) };
}

/**
 * One sleeve in the arm's own coordinates (pivot at the origin, hanging straight down), so it can be added to the
 * same group as the arm and swing with it. Its width follows the arm, and grows with how much looser than the
 * body the garment's chest is (an assumption: no size chart lists sleeve width).
 */
export function buildSleeve(p: BodyParams, spec: GarmentSpec): SleeveMesh {
  const arm = interpolators(armSections(p));
  const reach = armLength(p);
  const topY = Math.max(...armSections(p).map((s) => s.y));
  const drop =
    spec.sleeveLength !== undefined
      ? Math.min(Math.max(spec.sleeveLength - ARM_PIVOT_INSET, 8), reach + MAX_CUFF_PAST_WRIST)
      : SHORT_SLEEVE_FRACTION * reach;
  const cuffY = -drop;
  const looseness = Math.min(1.6, Math.max(1.08, 1 + 0.6 * (spec.chest / p.chest - 1)));

  const rings = ringHeights([cuffY, topY], 2).map((y) => ({
    y,
    r: (arm.girth(y) * looseness) / (2 * Math.PI) + FABRIC,
  }));
  return { ...buildTube(rings), cuffY };
}
