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
 * The garment's own size never depends on the body: a size is the same cloth whoever wears it. Each ring of the shell
 * has the garment's own outline (`cut`, from the chart alone: its girths, its shoulder width, its neckline, its
 * chest, waist and hip lines a fixed distance below the neck) and where it is placed on this body (`r`). The two
 * differ only where the body is bigger than the garment: the placed shell clears the body there, and the cloth
 * (drape.ts, which takes its lengths from the cut) is stretched over it. Sleeve width, the short-sleeve length,
 * the neckline and the fabric thickness are not in any size chart, so they are assumptions (below).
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
/** Garment length when the chart gives none: back length plus this, cm (the middle of the engine's top range). */
export const DEFAULT_LENGTH_OVER_BACK = 26;
/** The hem is never placed below this fraction of body height (mid-thigh: a tunic or a dress is not a top). */
export const LOWEST_HEM = 0.3;
/** A sleeve's girth where it leaves the body, as a share of the garment's chest girth (sleeve widths are not charted). */
const SLEEVE_TOP_GIRTH_SHARE = 0.36;
/** A long sleeve's cuff girth, as a share of the garment's chest girth (a rib cuff of about 21 cm on a 110 cm chest). */
const CUFF_GIRTH_SHARE = 0.19;
/** A short sleeve's length from the shoulder seam, cm. */
export const SHORT_SLEEVE_CM = 18;
/**
 * How far the neckline dips below the base of the neck at the centre front, and at the centre back, as shares of the
 * garment's chest girth (a crew neck: about 7 cm and 1.5 cm on a 110 cm chest). The neckline curves up from there to
 * the sides of the neck. A flat lay's photo shows the inside of the back through the neck opening, above the front
 * collar: cut at this depth, the shell's edge meets the collar printed in the photo.
 */
const FRONT_NECK_DROP_SHARE = 0.065;
const BACK_NECK_DROP_SHARE = 0.014;
/** The neckline's girth at the base of the neck, as a share of the garment's chest girth (about 40 cm on 104 cm). */
const NECK_GIRTH_SHARE = 0.39;
/**
 * How far below the base of the neck the garment's chest, waist and hip lines are, cm: where a pattern for a
 * 170 cm wearer puts them. They are the garment's, not the body's: a taller wearer does not move them.
 */
export const CHEST_BELOW_NECK = 22;
export const WAIST_BELOW_NECK = 39;
export const HIP_BELOW_NECK = 56;
/** A short sleeve's opening, as a share of its girth at the top. */
const SHORT_SLEEVE_OPENING = 0.9;
/** A sleeve is put on this much wider than the arm's sections, at least (they miss the point of the bent elbow). */
const ARM_MARGIN = 1.08;
/** A long sleeve may be this much longer than the arm, cm (it gathers above the cuff; longer would cover the hand). */
const MAX_CUFF_PAST_WRIST = 12;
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
  /** The garment's own outline here (same centre and angles as `r`): `r` is this, moved out where the body is in the way. */
  cut: number[];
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
  /** How far the neckline dips below `neckY` at the centre front and the centre back, cm. */
  frontNeckDrop: number;
  backNeckDrop: number;
}

/**
 * Height of the neckline at angle theta (0 = the wearer's left side, PI / 2 = the centre front, 3 PI / 2 = the
 * centre back): the base of the neck at the sides, dipping in a U to the front and the back.
 */
export function necklineY(frame: TopFrame, theta: number): number {
  const s = Math.sin(theta);
  return frame.neckY - (s > 0 ? frame.frontNeckDrop : frame.backNeckDrop) * s * s;
}

/** The shell's point at angle theta and height y, between its rings (x, z). */
function shellPointAt(frame: TopFrame, theta: number, y: number, inset = 0): [number, number] {
  const { rings } = frame;
  let i = 0;
  while (i < rings.length - 2 && rings[i + 1]!.y < y) i++;
  const a = rings[i]!;
  const b = rings[Math.min(i + 1, rings.length - 1)]!;
  const t = b.y > a.y ? Math.min(1, Math.max(0, (y - a.y) / (b.y - a.y))) : 0;
  const radius = ringRadiusAt(a.r, theta) * (1 - t) + ringRadiusAt(b.r, theta) * t - inset;
  const cx = a.cx * (1 - t) + b.cx * t;
  const cz = a.cz * (1 - t) + b.cz * t;
  return [cx + radius * Math.cos(theta), cz + radius * Math.sin(theta)];
}

export function defaultLength(p: BodyParams): number {
  const back = p.backLength ?? (H.neckBase - H.waist) * p.heightCm;
  return back + DEFAULT_LENGTH_OVER_BACK;
}

/**
 * How much wider than the body's shoulders the shell may be at shoulder height, cm (negative: narrower). The body
 * panels end a little inside the shoulder point, under the top of the sleeve, which carries on over the shoulder: a
 * panel reaching past it ends in a squared-off corner standing out over the arm. A garment whose shoulders are wider
 * has dropped shoulders: the extra width lies down the arm (the sleeve's job), not out sideways as a shelf.
 */
const SHOULDER_OVERHANG = -3;

/**
 * The shell's width at the shoulder seam. Wider garment shoulders than the body's are dropped shoulders: the width
 * beyond SHOULDER_OVERHANG lies down the arm, so it is added to the sleeve's length instead (see buildSleeve).
 */
function shoulderWidthOf(spec: GarmentSpec, model: BodyModel): number {
  const body = model.shoulderHalfWidth * 2;
  return Math.min(spec.shoulder ?? body + 1, body + SHOULDER_OVERHANG);
}

/** Garment girth by height: the chart's chest / waist / hip, the garment's shoulder width, a neck opening. */
function makeGirthFn(p: BodyParams, spec: GarmentSpec, model: BodyModel): (y: number) => number {
  const shoulderWidth = shoulderWidthOf(spec, model);
  const neckY = levelY(p, model, H.neckBase);
  const waist = spec.waist ?? spec.chest;
  const hip = spec.hip ?? waist;
  const keys: Array<[number, number]> = [
    [neckY - HIP_BELOW_NECK, hip],
    [neckY - WAIST_BELOW_NECK, waist],
    [neckY - CHEST_BELOW_NECK, spec.chest],
    [levelY(p, model, H.shoulder), ellipsePerimeter(shoulderWidth / 2, shoulderWidth / 2 / SHOULDER_ASPECT)],
    [neckY, NECK_GIRTH_SHARE * spec.chest],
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

  const keyYs = [hemY, neckY - HIP_BELOW_NECK, neckY - WAIST_BELOW_NECK, neckY - CHEST_BELOW_NECK, shoulderY, neckY].filter(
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
    const cut = shape.map((v) => v * scale);
    const r = cut.map((v, k) => Math.max(v, ri.bound[k]! + FABRIC));
    return { y: ri.y, cx: ri.body.cx, cz: ri.body.cz, r, girth: ri.girth, cut };
  });

  return {
    neckY,
    hemY,
    lengthCm,
    texWidthCm: Math.max(...rings.map((r) => r.girth)) / 2,
    frontNeckDrop: FRONT_NECK_DROP_SHARE * spec.chest,
    backNeckDrop: BACK_NECK_DROP_SHARE * spec.chest,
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
    const ys: number[] = [];
    for (let k = 0; k <= n; k++) {
      // from the left seam (180 deg) over the front (or the back) to the right seam (0 / 360 deg)
      const theta = Math.PI - zSign * (Math.PI * k) / n;
      // above the neckline there is no cloth: those points close up onto the neckline
      const top = necklineY(frame, theta);
      if (ring.y > top) {
        const [x, z] = shellPointAt(frame, theta, top);
        xs.push(x);
        zs.push(z);
        ys.push(top);
        continue;
      }
      const radius = ringRadiusAt(ring.r, theta);
      xs.push(ring.cx + radius * Math.cos(theta));
      zs.push(ring.cz + radius * Math.sin(theta));
      ys.push(ring.y);
    }
    const arc: number[] = [0];
    for (let k = 1; k <= n; k++) arc.push(arc[k - 1]! + Math.hypot(xs[k]! - xs[k - 1]!, zs[k]! - zs[k - 1]!));
    const total = arc[n]!;
    const halfPanel = ring.girth / 4; // half of the flat width: from the panel's centre to its edge
    for (let k = 0; k <= n; k++) {
      const i = r * perRing + k;
      positions.set([xs[k]!, ys[k]!, zs[k]!], i * 3);
      const sFrac = (arc[k]! - total / 2) / (total / 2); // -1 .. +1 across the panel
      const v = 1 - (frame.neckY - ys[k]!) / frame.lengthCm;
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

  // rows: hem outer, hem inner, neckline inner, neckline outer (the neckline dips at the front and back: necklineY)
  const rows: Array<{ ring: Ring; inset: number; lift: number; neckline: boolean }> = [
    { ring: hem, inset: 0, lift: 0, neckline: false },
    { ring: hem, inset: EDGE_THICKNESS, lift, neckline: false },
    { ring: neck, inset: EDGE_THICKNESS, lift: -lift, neckline: true },
    { ring: neck, inset: 0, lift: 0, neckline: true },
  ];
  const positions = new Float32Array(rows.length * perRow * 3);
  const uvs = new Float32Array(rows.length * perRow * 2);
  const point = (ring: Ring, neckline: boolean, theta: number, inset: number): [number, number, number] => {
    if (neckline) {
      const y = necklineY(frame, theta);
      const [x, z] = shellPointAt(frame, theta, y, inset);
      return [x, y, z];
    }
    const radius = ringRadiusAt(ring.r, theta) - inset;
    return [ring.cx + radius * Math.cos(theta), ring.y, ring.cz + radius * Math.sin(theta)];
  };
  rows.forEach(({ ring, inset, lift: rise, neckline }, row) => {
    const thetas = Array.from({ length: n + 1 }, (_, k) => Math.PI - (zSign * (Math.PI * k)) / n);
    const inner = thetas.map((t) => point(ring, neckline, t, inset));
    // arc length along the outer edge decides u, as for the panel
    const outer = thetas.map((t) => point(ring, neckline, t, 0));
    const outerArc: number[] = [0];
    for (let k = 1; k <= n; k++) {
      outerArc.push(outerArc[k - 1]! + Math.hypot(outer[k]![0] - outer[k - 1]![0], outer[k]![2] - outer[k - 1]![2]));
    }
    const total = outerArc[n]!;
    const halfPanel = ring.girth / 4;
    for (let k = 0; k <= n; k++) {
      const i = row * perRow + k;
      const [x, y, z] = inner[k]!;
      positions.set([x, y + rise, z], i * 3);
      const sFrac = (outerArc[k]! - total / 2) / (total / 2);
      uvs.set([0.5 + (uSign * sFrac * halfPanel) / frame.texWidthCm, 1 - (frame.neckY - y) / frame.lengthCm], i * 2);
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
  /** The sleeve as cut (same layout as `positions`): its own girths from the chart, before it is moved clear of the arm. */
  pattern: Float32Array;
  /**
   * For each ring of the tube (as laid out in `positions`), how far from the ring's centre the arm reaches, with a
   * margin: no part of the sleeve may come nearer its centre than this. 0 where it does not apply (the cuff's turned-in
   * edge, the dome over the shoulder).
   */
  armClearance: Float32Array;
  /** For each ring, the centre of the arm's section there (x, y, z in the arm's frame): the sleeve hangs off-centre. */
  armCentres: Float32Array;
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
  // a dropped shoulder's seam lies down the arm, and the sleeve is measured from there
  const dropped = Math.max(0, ((spec.shoulder ?? 0) - shoulderWidthOf(spec, model)) / 2);
  const own = (spec.sleeveLength ?? SHORT_SLEEVE_CM + ARM_PIVOT_INSET) - ARM_PIVOT_INSET + dropped;
  const full = Math.min(Math.max(own, 8), reach + MAX_CUFF_PAST_WRIST);
  const drop = Math.min(full, reach);
  const cuffY = -drop;
  // the sleeve's girth where it leaves the body follows the garment's chest (a roomy body has roomy sleeves); a long
  // sleeve narrows to a rib cuff, a short one stays open. Both from the chart alone
  const topGirth = SLEEVE_TOP_GIRTH_SHARE * spec.chest;
  const cuffGirth = spec.sleeveLength !== undefined ? CUFF_GIRTH_SHARE * spec.chest : topGirth * SHORT_SLEEVE_OPENING;

  // a round tube as cut, and placed: around the arm's own (slightly oval) section, at least as wide as the arm's
  // widest point (where the arm is bigger than the sleeve, the cloth is stretched over it)
  const cutRings: Array<{ y: number; r: number; cx: number; cz: number }> = [];
  const clearance: number[] = [0]; // (the cuff's turned-in edge comes first)
  const centres: number[][] = [];
  // which way is up across the arm (in the arm's own x / z), when the body model knows how the arm hangs: a sleeve
  // wider than the arm rests on top of it and its extra width hangs below, it does not stand up over the shoulder
  const frame = (model as Partial<{ armFrame: { x: number[]; z: number[] } }>).armFrame;
  const upX = frame ? frame.x[1]! : 0;
  const upZ = frame ? frame.z[1]! : 0;
  const upLength = Math.hypot(upX, upZ);
  const up: [number, number] = upLength > 1e-6 ? [upX / upLength, upZ / upLength] : [0, 0];
  const rings = ringHeights([cuffY, topY], 2).map((y) => {
    const ring = ringAt(arm, y);
    // along the cloth: a sleeve cut longer than it hangs is gathered, so it tapers over the cloth's own length
    const along = Math.min(1, Math.max(0, (y - cuffY) / (topY - cuffY)));
    const cut = (cuffGirth + (topGirth - cuffGirth) * along) / (2 * Math.PI) + FABRIC;
    // the tube is centred on the ring's own centre, so its offset needs no allowance; the arm's sections a little above
    // and below count too, and a margin for the bent elbow, whose point the sections miss (where the sleeve is put on
    // only: the cloth's own size is `cut`)
    const widest = Math.max(...[-1, 0, 1].map((d) => Math.max(...ringAt(arm, y + d).r))) * ARM_MARGIN + FABRIC;
    cutRings.push({ y, r: cut, cx: ring.cx, cz: ring.cz });
    clearance.push(widest);
    centres.push([ring.cx, y, ring.cz]);
    const hang = Math.max(0, cut - widest);
    return { y, r: Math.max(cut, widest), cx: ring.cx - up[0] * hang, cz: ring.cz - up[1] * hang };
  });
  const finish = (list: Array<{ y: number; r: number; cx: number; cz: number }>): typeof list => {
    const capRing = list[list.length - 1]!;
    for (const [rise, scale] of CAP_DOME) list.push({ ...capRing, y: capRing.y + rise, r: capRing.r * scale });
    // the cuff turns inwards, so the sleeve's edge has a thickness
    const cuff = list[0]!;
    list.unshift({ ...cuff, y: cuff.y + 0.12, r: cuff.r - EDGE_THICKNESS });
    return list;
  };
  const pattern = buildTube(finish(cutRings), topY).positions;
  const armClearance = Float32Array.from([...clearance, ...CAP_DOME.map(() => 0)]);
  const top = centres[centres.length - 1]!;
  const armCentres = Float32Array.from([centres[0]!, ...centres, ...CAP_DOME.map(() => top)].flat());
  return { ...buildTube(finish(rings), topY), cuffY, extra: full - drop, pattern, armClearance, armCentres };
}
