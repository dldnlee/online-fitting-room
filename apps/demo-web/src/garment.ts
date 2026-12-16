/**
 * TOP GARMENT SHELL (pure maths, no WebGL).
 *
 * A garment is not a photo pasted on the body. It is a shell built from the size chart, the way the mannequin
 * is built from the sliders: at the chest, waist and hip its circumference is the chart's garment girth (a flat
 * width is doubled, as the fit engine does), its shoulders are as wide as the chart says, its hem hangs the
 * charted length below the base of the neck, and its sleeves reach the charted length. A loose size therefore
 * *looks* loose and a long sleeve *looks* long, consistent with the verdicts the engine reports.
 *
 * The garment's photo (front and back) only supplies colour and print (flatLay.ts reads where its parts are). The front
 * panel of the flat garment wraps around the front half of the shell, the back panel around the back half (see
 * buildShellHalf); each sleeve's print wraps its sleeve.
 *
 * The shell is the garment as cut. drape.ts then lets it hang as cloth (morphScene.ts).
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
  ellipsePerimeter,
  makeInterpolator,
  type BodyParams,
} from './bodyGeometry';
import {
  RADIAL,
  bodyOutline,
  buildBodyModel,
  ringAt,
  ringPerimeter,
  ringRadiusAt,
  ringWidth,
  armLengthOf,
  levelY,
  type BodyModel,
  type Ring as OutlineRing,
} from './bodyModel';

// --- assumptions: not in any size chart -------------------------------------------------------------------

/** Gap kept between skin and fabric where the garment is as tight as the body, cm. */
export const FABRIC = 0.4;
/** A short sleeve ends this fraction of the arm length below the shoulder. */
export const SHORT_SLEEVE_FRACTION = 0.32;
/** Garment length when the chart gives none: back length plus this, cm (the middle of the engine's top range). */
export const DEFAULT_LENGTH_OVER_BACK = 26;
/** The hem is never placed below this fraction of body height: lower, the legs would poke through the shell. */
export const LOWEST_HEM = 0.4;
/** A sleeve's girth where it leaves the body, as a share of the garment's chest girth (sleeve widths are not charted). */
const SLEEVE_TOP_GIRTH_SHARE = 0.36;
/** The cuff's girth is taken from the arm this far above the wrist (below it the hand widens the arm's sections), cm. */
const WRIST_ABOVE = 2;
/** A long sleeve's cuff is this much looser than the arm where it ends, cm. */
const CUFF_EASE = 5;
/** A short sleeve's opening, as a share of its girth at the top. */
const SHORT_SLEEVE_OPENING = 0.9;
/** A long sleeve may be this much longer than the arm, cm (the rest gathers above the cuff). */
const MAX_CUFF_PAST_WRIST = 5;
/** Heights, relative to a ring's own, at which the body's outline also has to stay clear of the cloth, cm. */
const CLEARANCE_HEIGHTS = [-0.8, -0.4, 0.4, 0.8];
/** How strongly the garment's outline is rounded off over a ring's angles (Gaussian sigma, in samples of 64). */
const RELAX_SIGMA = 3.5;
/** How far the cloth's shape is smoothed over height (Gaussian sigma), cm. */
const HANG_SMOOTHING = 1.6;
/** The dome that closes the sleeve over the top of the arm: [rise above the arm's top cm, share of the width]. */
const CAP_DOME: Array<[number, number]> = [[0.35, 0.9], [0.65, 0.68], [0.85, 0.4]];
/** Thickness of a hem, a cuff or a neckline edge: how far its inner edge sits inside the outer one, cm. */
export const EDGE_THICKNESS = 0.3;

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

// --- the shell ---------------------------------------------------------------------------------------------

/**
 * One cross-section of the shell, as radii from (cx, cz) at RADIAL equal angles starting at +x and turning towards
 * +z (the front). The shell is the garment's own outline, or the body's plus FABRIC where the garment would be
 * tighter than the body.
 */
export interface Ring extends OutlineRing {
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

/**
 * How much wider than the body's shoulders the shell may be at shoulder height, cm. A garment whose shoulders are
 * wider still has dropped shoulders: the extra width hangs down over the top of the arm (the sleeve's job), it does
 * not stand out sideways as a shelf.
 */
const SHOULDER_OVERHANG = 2;

/** Garment girth by height: the chart's chest / waist / hip, the garment's shoulder width, a neck opening. */
function shoulderWidthOf(spec: GarmentSpec, model: BodyModel): number {
  const body = model.shoulderHalfWidth * 2;
  return Math.min(spec.shoulder ?? body + 1, body + SHOULDER_OVERHANG);
}

function makeGirthFn(p: BodyParams, spec: GarmentSpec, model: BodyModel): (y: number) => number {
  const shoulderWidth = shoulderWidthOf(spec, model);
  const neckGirth = ringPerimeter(ringAt(model.torso, levelY(p, model, H.neckBase)).r);
  const waist = spec.waist ?? spec.chest;
  const hip = spec.hip ?? waist;
  const keys: Array<[number, number]> = [
    [levelY(p, model, H.hip), hip],
    [levelY(p, model, H.waist), waist],
    [levelY(p, model, H.chest), spec.chest],
    [levelY(p, model, H.shoulder), ellipsePerimeter(shoulderWidth / 2, shoulderWidth / 2 / SHOULDER_ASPECT)],
    [levelY(p, model, H.neckBase), neckGirth * 1.1],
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

/** Rings closer than this are not worth a ring of their own, cm. */
const MIN_RING_SPACING = 0.2;

/**
 * The regular rings plus a ring at each height where the body has one (the body's rings are close together
 * where its outline changes fast, as at the shoulders), so that the shell follows the body between its rings
 * as well as at them: a straight chord across a bulge would cut into it.
 */
function withBodyHeights(regular: number[], model: BodyModel, lo: number, hi: number): number[] {
  const out = [...regular];
  const bodyYs = [...model.torso.map((r) => r.y), ...model.legL.filter((r) => r.y < model.crotchY + 2).map((r) => r.y)];
  for (const y of bodyYs.sort((a, b) => a - b)) {
    if (y <= lo || y >= hi) continue;
    if (out.every((v) => Math.abs(v - y) >= MIN_RING_SPACING)) out.push(y);
  }
  return out.sort((a, b) => a - b);
}

/** Circular Gaussian low-pass of a ring's radii; sigma is in samples (RADIAL samples make a full turn). */
function relaxRadii(r: readonly number[], sigma: number): number[] {
  const half = Math.ceil(sigma * 3);
  const weights: number[] = [];
  let sum = 0;
  for (let d = -half; d <= half; d++) {
    const w = Math.exp(-(d * d) / (2 * sigma * sigma));
    weights.push(w);
    sum += w;
  }
  return r.map((_, k) => {
    let acc = 0;
    for (let d = -half; d <= half; d++) acc += weights[d + half]! * r[(k + d + RADIAL * 4) % RADIAL]!;
    return acc / sum;
  });
}

const smoothstep = (t: number): number => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

export function topFrame(p: BodyParams, spec: GarmentSpec, model: BodyModel = buildBodyModel(p)): TopFrame {
  const neckY = levelY(p, model, H.neckBase);
  const lengthCm = spec.length ?? defaultLength(p);
  const hemY = Math.max(neckY - lengthCm, levelY(p, model, LOWEST_HEM));
  const girthAt = makeGirthFn(p, spec, model);
  const shoulderY = levelY(p, model, H.shoulder);
  const shoulderWidth = shoulderWidthOf(spec, model);

  const keyYs = [hemY, levelY(p, model, H.waist), levelY(p, model, H.chest), shoulderY, neckY].filter(
    (y) => y >= hemY && y <= neckY,
  );
  // 1. the shape cloth takes at each height: the body's outline, rounded off the looser the garment is (loose cloth
  //    hangs from where it touches the body; it does not follow every bump)
  const raw = withBodyHeights(ringHeights(keyYs, 2), model, hemY, neckY).map((y) => {
    const girth = girthAt(y);
    const body = bodyOutline(model, y);
    // where the body's outline runs close to horizontal (the slope of the shoulders), an offset sideways alone is
    // almost no clearance at all: the cloth must clear the body a little above and below its own height as well
    const around = CLEARANCE_HEIGHTS.map((d) => bodyOutline(model, y + d).r);
    const bound = body.r.map((v, k) => Math.max(v, ...around.map((r) => r[k]!)));
    const ease = girth / ringPerimeter(body.r);
    const relaxed = relaxRadii(body.r, RELAX_SIGMA);
    const round = smoothstep((ease - 1.03) / 0.12);
    return { y, girth, body, bound, shape: body.r.map((v, k) => v + (relaxed[k]! - v) * round) };
  });
  // 2. and it hangs in one piece: smooth that shape over height, so there is no ripple from ring to ring
  const hang = raw.map((ri) => {
    const acc = new Array<number>(RADIAL).fill(0);
    let sum = 0;
    for (const rj of raw) {
      const dy = rj.y - ri.y;
      if (Math.abs(dy) > 3 * HANG_SMOOTHING) continue;
      const w = Math.exp(-(dy * dy) / (2 * HANG_SMOOTHING * HANG_SMOOTHING));
      for (let k = 0; k < RADIAL; k++) acc[k]! += w * rj.shape[k]!;
      sum += w;
    }
    return acc.map((v) => v / sum);
  });
  // 3. the garment's own outline is that shape, scaled evenly until its perimeter is the garment's girth (at the
  //    shoulder seam: until it is as wide as the garment's shoulders), and never inside the body
  const rings: Ring[] = raw.map((ri, i) => {
    const shape = hang[i]!;
    const scale = Math.abs(ri.y - shoulderY) < 1e-9 ? shoulderWidth / ringWidth(shape) : ri.girth / ringPerimeter(shape);
    const r = shape.map((v, k) => Math.max(v * scale, ri.bound[k]! + FABRIC));
    return { y: ri.y, cx: ri.body.cx, cz: ri.body.cz, r, girth: ri.girth };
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
      // from the left seam (180 deg) over the front (or the back) to the right seam (0 / 360 deg)
      const theta = Math.PI - zSign * (Math.PI * k) / n;
      const radius = ringRadiusAt(ring.r, theta);
      xs.push(ring.cx + radius * Math.cos(theta));
      zs.push(ring.cz + radius * Math.sin(theta));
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

/**
 * The thickness of the shell's two open edges, as a thin band turned inwards at the hem and at the neckline: without
 * it the cloth is a sheet of paper with nothing between its outside and its inside. Same layout and UVs as
 * buildShellHalf (the band carries the colour of the ring it continues), so it can share that half's material.
 */
export function buildShellEdges(frame: TopFrame, side: 'front' | 'back'): ShellMesh {
  const n = SHELL_HALF_SEGMENTS;
  const perRow = n + 1;
  const zSign = side === 'front' ? 1 : -1;
  const uSign = side === 'front' ? 1 : -1;
  const hem = frame.rings[0]!;
  const neck = frame.rings[frame.rings.length - 1]!;
  const lift = 0.12; // how far the band rises (hem) or drops (neckline) as it turns inwards

  // rows: hem outer, hem inner, neckline inner, neckline outer
  const rows: Array<{ ring: Ring; inset: number; y: number }> = [
    { ring: hem, inset: 0, y: hem.y },
    { ring: hem, inset: EDGE_THICKNESS, y: hem.y + lift },
    { ring: neck, inset: EDGE_THICKNESS, y: neck.y - lift },
    { ring: neck, inset: 0, y: neck.y },
  ];
  const positions = new Float32Array(rows.length * perRow * 3);
  const uvs = new Float32Array(rows.length * perRow * 2);
  rows.forEach(({ ring, inset, y }, row) => {
    const xs: number[] = [];
    const zs: number[] = [];
    for (let k = 0; k <= n; k++) {
      const theta = Math.PI - (zSign * (Math.PI * k)) / n;
      const radius = ringRadiusAt(ring.r, theta) - inset;
      xs.push(ring.cx + radius * Math.cos(theta));
      zs.push(ring.cz + radius * Math.sin(theta));
    }
    // arc length of the outer ring decides u, as for the panel
    const outerArc: number[] = [0];
    for (let k = 1; k <= n; k++) {
      const a0 = Math.PI - (zSign * (Math.PI * (k - 1))) / n;
      const a1 = Math.PI - (zSign * (Math.PI * k)) / n;
      const r0 = ringRadiusAt(ring.r, a0);
      const r1 = ringRadiusAt(ring.r, a1);
      outerArc.push(
        outerArc[k - 1]! + Math.hypot(r1 * Math.cos(a1) - r0 * Math.cos(a0), r1 * Math.sin(a1) - r0 * Math.sin(a0)),
      );
    }
    const total = outerArc[n]!;
    const halfPanel = ring.girth / 4;
    const v = 1 - (frame.neckY - ring.y) / frame.lengthCm;
    for (let k = 0; k <= n; k++) {
      const i = row * perRow + k;
      positions.set([xs[k]!, y, zs[k]!], i * 3);
      const sFrac = (outerArc[k]! - total / 2) / (total / 2);
      uvs.set([0.5 + (uSign * sFrac * halfPanel) / frame.texWidthCm, v], i * 2);
    }
  });

  const indices: number[] = [];
  for (const first of [0, 2]) {
    for (let k = 0; k < n; k++) {
      const a0 = first * perRow + k;
      const a1 = a0 + 1;
      const b0 = (first + 1) * perRow + k;
      const b1 = b0 + 1;
      if (side === 'front') indices.push(a0, b0, a1, a1, b0, b1);
      else indices.push(a0, a1, b0, a1, b1, b0);
    }
  }
  return { positions, uvs, indices: Uint32Array.from(indices) };
}

// --- sleeves -----------------------------------------------------------------------------------------------

export interface TubeMesh {
  positions: Float32Array;
  indices: Uint32Array;
  /**
   * u round the tube (0 and 1 = its outer side, 0.25 = the front, 0.5 = the underside), v along it (1 = the top,
   * 0 = the cuff). See flatLay.ts's bakeSleeves.
   */
  uvs?: Float32Array;
}

export interface SleeveMesh extends TubeMesh {
  /** Height of the cuff in the arm's own coordinates (0 = the arm's pivot, negative = down), cm. */
  cuffY: number;
  /**
   * Length the sleeve has beyond the wrist, cm. It is cut to end at the wrist (a cuff is snug and stops there); the
   * cloth draped from it (drape.ts) is given this much more length above the cuff, so it gathers there as a long
   * sleeve does.
   */
  extra: number;
}

export const SLEEVE_RADIAL = 32;

/**
 * A circular tube along y, rings from the lowest up, open at the bottom (the cuff) and capped at the top. Each ring
 * has one vertex more than it has sides (the first again, with u = 1), so the texture can wrap round it. v runs
 * from the first ring (0) to `topY` (1).
 */
function buildTube(rings: Array<{ y: number; r: number; cx: number; cz: number }>, topY: number): TubeMesh {
  const radial = SLEEVE_RADIAL;
  const per = radial + 1;
  const bottomY = rings[0]!.y;
  const vOf = (y: number): number => Math.min(1, Math.max(0, (y - bottomY) / (topY - bottomY || 1)));
  const positions = new Float32Array((rings.length * per + 1) * 3);
  const uvs = new Float32Array((rings.length * per + 1) * 2);
  rings.forEach((ring, r) => {
    for (let k = 0; k <= radial; k++) {
      const theta = (k / radial) * Math.PI * 2;
      positions.set([ring.cx + ring.r * Math.cos(theta), ring.y, ring.cz + ring.r * Math.sin(theta)], (r * per + k) * 3);
      uvs.set([k / radial, vOf(ring.y)], (r * per + k) * 2);
    }
  });
  const top = rings.length * per;
  const last0 = rings[rings.length - 1]!;
  positions.set([last0.cx, last0.y, last0.cz], top * 3);
  uvs.set([0.5, 1], top * 2);

  const indices: number[] = [];
  for (let r = 0; r < rings.length - 1; r++) {
    for (let k = 0; k < radial; k++) {
      const a0 = r * per + k;
      const a1 = a0 + 1;
      const b0 = (r + 1) * per + k;
      const b1 = b0 + 1;
      indices.push(a0, b0, a1, a1, b0, b1);
    }
  }
  const last = (rings.length - 1) * per;
  for (let k = 0; k < radial; k++) indices.push(top, last + k + 1, last + k);
  return { positions, indices: Uint32Array.from(indices), uvs };
}

/**
 * One sleeve in the arm's own coordinates (pivot at the origin, hanging straight down), so it can be added to the
 * same group as the arm and swing with it. Its width follows the arm, and grows with how much looser than the
 * body the garment's chest is (an assumption: no size chart lists sleeve width).
 */
export function buildSleeve(p: BodyParams, spec: GarmentSpec, model: BodyModel = buildBodyModel(p)): SleeveMesh {
  const arm = model.armL;
  const reach = armLengthOf(p, model);
  // the sleeve covers the arm up to the top of its rounded shoulder cap, and closes over that with a small dome
  const topY = arm[arm.length - 1]!.y;
  const full =
    spec.sleeveLength !== undefined
      ? Math.min(Math.max(spec.sleeveLength - ARM_PIVOT_INSET, 8), reach + MAX_CUFF_PAST_WRIST)
      : SHORT_SLEEVE_FRACTION * reach;
  const drop = Math.min(full, reach);
  const cuffY = -drop;
  const looseness = Math.min(1.6, Math.max(1.08, 1 + 0.6 * (spec.chest / p.chest - 1)));
  // the sleeve's girth where it leaves the body follows the garment's chest (a roomy body has roomy sleeves); a long
  // sleeve narrows to a cuff a little looser than the wrist, a short one stays open
  const topGirth = SLEEVE_TOP_GIRTH_SHARE * spec.chest;
  const cuffGirth =
    spec.sleeveLength !== undefined
      ? ringPerimeter(ringAt(arm, Math.max(cuffY, WRIST_ABOVE - reach)).r) + CUFF_EASE
      : topGirth * SHORT_SLEEVE_OPENING;

  // a round tube around the arm's own (slightly oval) section: as wide as the arm's widest point, as the looseness
  // asks for, or as the sleeve's own girth there, whichever is most
  const rings = ringHeights([cuffY, topY], 2).map((y) => {
    const ring = ringAt(arm, y);
    const along = Math.min(1, Math.max(0, (y - cuffY) / (topY - cuffY)));
    const own = (cuffGirth + (topGirth - cuffGirth) * along) / (2 * Math.PI);
    const equivalent = (ringPerimeter(ring.r) * looseness) / (2 * Math.PI);
    const widest = Math.max(...ring.r); // the tube is centred on the ring's own centre, so its offset needs no allowance
    return { y, r: Math.max(equivalent, widest, own) + FABRIC, cx: ring.cx, cz: ring.cz };
  });
  const capRing = rings[rings.length - 1]!;
  for (const [rise, scale] of CAP_DOME) rings.push({ ...capRing, y: capRing.y + rise, r: capRing.r * scale });
  // the cuff turns inwards, so the sleeve's edge has a thickness
  const cuff = rings[0]!;
  rings.unshift({ ...cuff, y: cuff.y + 0.12, r: cuff.r - EDGE_THICKNESS });
  return { ...buildTube(rings, topY), cuffY, extra: full - drop };
}
