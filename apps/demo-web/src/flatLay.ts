/**
 * READING A FLAT-LAY PRODUCT PHOTO OF A TOP (pure functions on a cutout raster, no DOM).
 *
 * Shop flat lays are styled, not measured: the sleeves are angled down, laid over the body, the shoulders slope.
 * So the photo is not used for the garment's size (the size chart is), only to find where its parts are, so that
 * the right pixels end up on the right part of the 3D garment:
 *
 * - the collar top and the hem (the garment's length runs between them),
 * - the centre line and the body's width at the hem (the body panel runs between its sides),
 * - each sleeve's top edge, from the shoulder point down to the cuff (the sleeve's print is read along it).
 *
 * These are found from the outline alone. Where a sleeve lies over the body its underside cannot be seen, so the
 * sleeve's width in the photo is a proportion of the body's (SLEEVE_TOP_SHARE, SLEEVE_CUFF_SHARE).
 *
 * This is the step an AI model can replace: anything that returns a FlatLay (from part segmentation or keypoints)
 * plugs into the rest of the pipeline unchanged.
 */
import type { Raster } from './imageCutout';

export type Pt = [number, number];

export interface SleeveTrace {
  /** The sleeve's top (outer) edge in photo pixels, from the shoulder point to the cuff's outer corner. */
  edge: Pt[];
  /** Length of the edge, px. */
  length: number;
}

export interface FlatLay {
  /** The garment's centre line, px. */
  centerX: number;
  /** Top of the collar (the high point of the shoulder), px. */
  topY: number;
  /** The hem at the centre, px. */
  hemY: number;
  /** Half the body's width just above the hem, px. */
  hemHalf: number;
  /** Sleeves by the side of the photo they are on (a front view shows the wearer's left sleeve on the right). */
  sleeves: { left: SleeveTrace | null; right: SleeveTrace | null };
}

/** The sleeve's flat width in the photo where it joins the body, and at the cuff, as shares of the body's flat width. */
export const SLEEVE_TOP_SHARE = 0.36;
export const SLEEVE_CUFF_SHARE = 0.26;
/** The shoulder point is at least this far out from the centre line, as a share of the body's half width. */
export const SHOULDER_OUT = 0.8;

const OPAQUE = 128;

const opaque = (r: Raster, x: number, y: number): boolean => r.data[(y * r.width + x) * 4 + 3]! >= OPAQUE;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** The opaque run of row y that contains x (or the nearest one within `reach`), as [left, right], or null. */
function runAt(r: Raster, y: number, x: number, reach: number): [number, number] | null {
  let cx = Math.round(x);
  if (cx < 0 || cx >= r.width) return null;
  if (!opaque(r, cx, y)) {
    let found = -1;
    for (let d = 1; d <= reach && found < 0; d++) {
      if (cx - d >= 0 && opaque(r, cx - d, y)) found = cx - d;
      else if (cx + d < r.width && opaque(r, cx + d, y)) found = cx + d;
    }
    if (found < 0) return null;
    cx = found;
  }
  let a = cx;
  let b = cx;
  while (a > 0 && opaque(r, a - 1, y)) a--;
  while (b < r.width - 1 && opaque(r, b + 1, y)) b++;
  return [a, b];
}

/** Null when the raster holds no garment, or one too small to read. */
export function readFlatLay(r: Raster): FlatLay | null {
  const { width: W, height: H } = r;
  const left = new Array<number>(H).fill(-1);
  const right = new Array<number>(H).fill(-1);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!opaque(r, x, y)) continue;
      if (left[y]! < 0) left[y] = x;
      right[y] = x;
    }
  }
  const rows = left.map((v, y) => (v >= 0 ? y : -1)).filter((y) => y >= 0);
  if (rows.length < 20) return null;
  const top = rows[0]!;
  const bottom = rows[rows.length - 1]!;
  const span = bottom - top;

  // the centre: the middle of the outline over the shoulders, which are symmetric even where the sleeves are not
  const shoulderRows = rows.filter((y) => y > top + span * 0.03 && y < top + span * 0.25);
  const centerX = median(shoulderRows.map((y) => (left[y]! + right[y]!) / 2));

  // the hem: the lowest row with the garment at its centre (a sleeve may hang lower beside it)
  let hemY = bottom;
  while (hemY > top && !runAt(r, hemY, centerX, Math.round(W * 0.02))) hemY--;
  const length = hemY - top;
  if (length < 20) return null;

  // the body's half width just above the hem, from its run through the centre
  const halves: number[] = [];
  for (let y = Math.round(hemY - length * 0.05); y <= hemY - length * 0.015; y++) {
    const run = runAt(r, y, centerX, Math.round(W * 0.02));
    if (run) halves.push(Math.min(centerX - run[0], run[1] - centerX));
  }
  const hemHalf = halves.length > 0 ? median(halves) : (right[hemY]! - left[hemY]!) / 2;

  const trace = (outline: number[], dir: -1 | 1): SleeveTrace | null => {
    const step = Math.max(1, Math.round(length * 0.02));
    const out = (y: number): number => dir * (outline[y]! - centerX); // distance out from the centre line
    // the shoulder point: where the outline, running down and out from the collar, turns steeper than 45 degrees
    let sp = -1;
    for (let y = top + step; y + step <= hemY; y += 1) {
      if (outline[y]! < 0 || outline[y + step]! < 0) continue;
      // the seam is near the body's side line (a styled lay hides it under a smooth curve): not up by the collar,
      // where the strip read across the sleeve would reach into the neckline
      if (out(y) < hemHalf * SHOULDER_OUT) continue;
      if (out(y + step) - out(y) <= step) {
        sp = y;
        break;
      }
    }
    if (sp < 0) return null;
    // the cuff: below the shoulder point, where the outline turns back in towards the body faster than 45 degrees
    let end = -1;
    for (let y = sp + step; y + step <= bottom; y++) {
      if (outline[y + step]! < 0) break;
      if (out(y) - out(y + step) > step) {
        end = y;
        break;
      }
    }
    if (end < 0) end = bottom;
    // a sleeve that never reaches out beyond the body is not a sleeve (a sleeveless top)
    let widest = 0;
    for (let y = sp; y <= end; y++) widest = Math.max(widest, out(y));
    if (widest < hemHalf * 1.05 || end - sp < step * 2) return null;

    const edge: Pt[] = [];
    const every = Math.max(1, Math.round(length / 120));
    for (let y = sp; y <= end; y += every) edge.push([outline[y]!, y]);
    if (edge[edge.length - 1]![1] !== end) edge.push([outline[end]!, end]);
    let total = 0;
    for (let i = 1; i < edge.length; i++) total += Math.hypot(edge[i]![0] - edge[i - 1]![0], edge[i]![1] - edge[i - 1]![1]);
    return { edge, length: total };
  };

  return {
    centerX,
    topY: top,
    hemY,
    hemHalf,
    sleeves: { left: trace(left, -1), right: trace(right, 1) },
  };
}

/** The point a fraction t (0 = shoulder, 1 = cuff) along a polyline by arc length, and the unit direction there. */
export function alongEdge(edge: readonly Pt[], t: number): { p: Pt; d: Pt } {
  const lengths: number[] = [0];
  for (let i = 1; i < edge.length; i++) {
    lengths.push(lengths[i - 1]! + Math.hypot(edge[i]![0] - edge[i - 1]![0], edge[i]![1] - edge[i - 1]![1]));
  }
  const total = lengths[lengths.length - 1]!;
  const at = Math.min(Math.max(t, 0), 1) * total;
  let i = 1;
  while (i < edge.length - 1 && lengths[i]! < at) i++;
  const a = edge[i - 1]!;
  const b = edge[i]!;
  const seg = lengths[i]! - lengths[i - 1]! || 1;
  const u = (at - lengths[i - 1]!) / seg;
  // direction from a wider window than one segment, so a jagged outline does not twist the strip
  const lo = edge[Math.max(0, i - 4)]!;
  const hi = edge[Math.min(edge.length - 1, i + 3)]!;
  const dl = Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) || 1;
  return { p: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], d: [(hi[0] - lo[0]) / dl, (hi[1] - lo[1]) / dl] };
}

/**
 * Where to read a sleeve's print in the photo: the point at fraction t along the sleeve (0 = shoulder, 1 = cuff)
 * and s across it (0 = its top edge, 1 = its underside), px. `side` is the side of the photo the sleeve is on.
 */
export function sleevePoint(lay: FlatLay, side: 'left' | 'right', t: number, s: number): Pt | null {
  const trace = lay.sleeves[side];
  if (!trace) return null;
  const { p, d } = alongEdge(trace.edge, t);
  // inwards: the edge's direction turned towards the body
  const n: Pt = side === 'left' ? [-d[1], d[0]] : [d[1], -d[0]];
  if (n[0] * (lay.centerX - p[0]) < 0) {
    n[0] = -n[0];
    n[1] = -n[1];
  }
  const share = SLEEVE_TOP_SHARE + (SLEEVE_CUFF_SHARE - SLEEVE_TOP_SHARE) * t;
  const width = share * lay.hemHalf * 2;
  return [p[0] + n[0] * width * s, p[1] + n[1] * width * s];
}

// --- the sleeves' texture -------------------------------------------------------------------------------------

export interface LaidPhoto {
  raster: Raster;
  lay: FlatLay;
  /** Main colour, 0..1: shows where the photo has nothing to give. */
  color: [number, number, number];
}

/** How far in from the sleeve's edges the print is read, as a share of its width (the edge pixels are background-tinged). */
const EDGE_INSET = 0.05;

function sample(r: Raster, x: number, y: number, out: Uint8ClampedArray, o: number): boolean {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 + 1 >= r.width || y0 + 1 >= r.height) return false;
  const fx = x - x0;
  const fy = y - y0;
  const i00 = (y0 * r.width + x0) * 4;
  const i10 = i00 + 4;
  const i01 = i00 + r.width * 4;
  const i11 = i01 + 4;
  const d = r.data;
  if (Math.min(d[i00 + 3]!, d[i10 + 3]!, d[i01 + 3]!, d[i11 + 3]!) < OPAQUE) return false;
  for (let c = 0; c < 3; c++) {
    const top = d[i00 + c]! + (d[i10 + c]! - d[i00 + c]!) * fx;
    const bottom = d[i01 + c]! + (d[i11 + c]! - d[i01 + c]!) * fx;
    out[o + c] = top + (bottom - top) * fy;
  }
  out[o + 3] = 255;
  return true;
}

/**
 * The texture wrapped round both sleeves (see garment.ts's buildSleeve for its layout): the wearer's left sleeve
 * in the left half, the right sleeve in the right half. Across each half, u runs round the sleeve from its outer
 * side over the front to the underside and back over the back; the front photo's sleeve covers the front, the back
 * photo's the back. Down the texture, from the shoulder (top row) to the cuff.
 */
export function bakeSleeves(front: LaidPhoto, back: LaidPhoto, width = 512, height = 256): Raster {
  const out: Raster = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const half = width / 2;
  // a front view shows the wearer's left sleeve on the right of the photo; a back view shows it on the left
  const sources: Array<{ front: 'left' | 'right'; back: 'left' | 'right' }> = [
    { front: 'right', back: 'left' },
    { front: 'left', back: 'right' },
  ];
  for (let j = 0; j < height; j++) {
    const t = j / (height - 1);
    for (let i = 0; i < width; i++) {
      const sleeve = i < half ? 0 : 1;
      const theta = (((i % half) + 0.5) / half) * Math.PI * 2;
      const onFront = theta <= Math.PI;
      const photo = onFront ? front : back;
      const side = onFront ? sources[sleeve]!.front : sources[sleeve]!.back;
      const s = onFront ? theta / Math.PI : (2 * Math.PI - theta) / Math.PI;
      const o = (j * width + i) * 4;
      const at = sleevePoint(photo.lay, side, t, EDGE_INSET + s * (1 - 2 * EDGE_INSET));
      if (at && sample(photo.raster, at[0], at[1], out.data, o)) continue;
      out.data[o] = photo.color[0] * 255;
      out.data[o + 1] = photo.color[1] * 255;
      out.data[o + 2] = photo.color[2] * 255;
      out.data[o + 3] = 255;
    }
  }
  return out;
}

/** The sleeve's outline in the photo as a polygon (top edge down, underside back up), px. */
export function sleevePolygon(lay: FlatLay, side: 'left' | 'right', steps = 24): Pt[] | null {
  if (!lay.sleeves[side]) return null;
  const top: Pt[] = [];
  const under: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    top.push(sleevePoint(lay, side, t, 0)!);
    under.push(sleevePoint(lay, side, t, 1)!);
  }
  // past the cuff a little, so its whole end is covered
  const end = alongEdge(lay.sleeves[side]!.edge, 1).d;
  const pad = lay.hemHalf * 0.03;
  top[steps] = [top[steps]![0] + end[0] * pad, top[steps]![1] + end[1] * pad];
  under[steps] = [under[steps]![0] + end[0] * pad, under[steps]![1] + end[1] * pad];
  return [...top, ...under.reverse()];
}

function inside(poly: readonly Pt[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/**
 * The body panel's pixels alone, for wrapping round the body: the sleeves (which lie over the body in a flat lay)
 * and the background are filled from the body's own print, by carrying the nearest body pixel of the same row
 * sideways. A stripe or a print's row so runs on out to the side seams and up over the shoulders, instead of a
 * sleeve's cuff or the background showing there. Rows with no body pixel at all take the nearest row that has one.
 */
export function bodyPanel(src: Raster, lay: FlatLay, color?: readonly [number, number, number]): Raster {
  const { width: W, height: H } = src;
  const keep = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) keep[i] = src.data[i * 4 + 3]! >= OPAQUE ? 1 : 0;
  for (const side of ['left', 'right'] as const) {
    const poly = sleevePolygon(lay, side);
    if (!poly) continue;
    const xs = poly.map((p) => p[0]);
    const ys = poly.map((p) => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)));
    const x1 = Math.min(W - 1, Math.ceil(Math.max(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inside(poly, x + 0.5, y + 0.5)) keep[y * W + x] = 0;
  }
  const out: Raster = { width: W, height: H, data: new Uint8ClampedArray(src.data.length) };
  const filled = new Uint8Array(H);
  const cx = Math.min(W - 1, Math.max(0, Math.round(lay.centerX)));
  for (let y = 0; y < H; y++) {
    const row = y * W;
    // the body's span in this row: from the centre outwards on each side, past a hole at the centre (the neckline) to
    // the first body pixel, then on to the end of that run. Loose pixels beyond it (a sleeve wider than the strip read
    // for it) are not the body
    let lo = cx;
    while (lo >= 0 && !keep[row + lo]) lo--;
    let hi = cx;
    while (hi < W && !keep[row + hi]) hi++;
    if (lo < 0 && hi >= W) continue;
    if (lo < 0) lo = hi;
    if (hi >= W) hi = lo;
    while (lo > 0 && keep[row + lo - 1]) lo--;
    while (hi < W - 1 && keep[row + hi + 1]) hi++;
    filled[y] = 1;
    for (let x = 0; x < W; x++) {
      const o = (row + x) * 4;
      out.data[o + 3] = 255;
      let f = x < lo ? lo : x > hi ? hi : x;
      if (f === x && !keep[row + x]) {
        // a gap inside the body: with nothing behind it (a drawn neckline), the main colour; else the nearer body pixel
        if (color && src.data[o + 3]! < OPAQUE) {
          out.data[o] = color[0] * 255;
          out.data[o + 1] = color[1] * 255;
          out.data[o + 2] = color[2] * 255;
          continue;
        }
        f = lo;
        for (let d = 1; d < W; d++) {
          if (x - d >= lo && keep[row + x - d]) {
            f = x - d;
            break;
          }
          if (x + d <= hi && keep[row + x + d]) {
            f = x + d;
            break;
          }
        }
      }
      out.data.set(src.data.subarray((row + f) * 4, (row + f) * 4 + 3), o);
    }
  }
  for (let y = 0; y < H; y++) {
    if (filled[y]) continue;
    let d = 1;
    let from = -1;
    while (from < 0 && d < H) {
      if (y + d < H && filled[y + d]) from = y + d;
      else if (y - d >= 0 && filled[y - d]) from = y - d;
      d++;
    }
    if (from >= 0) out.data.copyWithin(y * W * 4, from * W * 4, (from + 1) * W * 4);
  }
  return followShoulders(src, lay, out);
}

/** How far down from the collar the shoulder line is straightened (followShoulders), as a share of the length. */
export const SHOULDER_DEPTH = 0.18;

/**
 * A flat lay's shoulders slope down steeply from the collar; the top rows of the photo are mostly collar and
 * background. Each column of the panel is stretched up so that the garment's own top edge in that column (the
 * shoulder line) becomes the top row, fading out by SHOULDER_DEPTH of the length: the shoulders of the 3D garment
 * then show the print that lies along the shoulders in the photo.
 */
function followShoulders(original: Raster, lay: FlatLay, panel: Raster): Raster {
  const { width: W, height: H } = panel;
  const top = Math.round(lay.topY);
  const depth = (lay.hemY - lay.topY) * SHOULDER_DEPTH;
  const out: Raster = { width: W, height: H, data: new Uint8ClampedArray(panel.data) };
  // the collar: as far out as the garment reaches along its top rows. Inside it, the top edge of a column is the
  // neckline's, which stays where it is
  let collar = 0;
  for (let y = top; y <= top + Math.max(1, depth * 0.08) && y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (original.data[(y * W + x) * 4 + 3]! >= OPAQUE) collar = Math.max(collar, Math.abs(x - lay.centerX));
    }
  }
  for (let x = 0; x < W; x++) {
    if (Math.abs(x - lay.centerX) <= collar) continue;
    let edge = top;
    while (edge < H && original.data[(edge * W + x) * 4 + 3]! < OPAQUE) edge++;
    edge = Math.min(edge, top + depth * 0.9);
    if (edge <= top) continue;
    for (let y = top; y < top + depth && y < H; y++) {
      const src = edge + ((y - top) * (top + depth - edge)) / depth;
      const y0 = Math.min(H - 1, Math.floor(src));
      const y1 = Math.min(H - 1, y0 + 1);
      const f = src - y0;
      const o = (y * W + x) * 4;
      for (let c = 0; c < 4; c++) {
        out.data[o + c] = panel.data[(y0 * W + x) * 4 + c]! * (1 - f) + panel.data[(y1 * W + x) * 4 + c]! * f;
      }
    }
  }
  return out;
}
