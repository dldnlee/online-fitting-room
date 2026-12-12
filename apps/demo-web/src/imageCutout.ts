/**
 * Turning a garment photo into a cutout and measuring it (pure functions on RGBA pixels, no DOM).
 *
 * PLACEHOLDER for the real ingestion step. A product photo on a plain background is cut out by flood-filling
 * from the border; a PNG that already has a transparent background is used as it is. This fails where the
 * garment is the same colour as its background (a white shirt on white): a proper segmentation model should
 * replace it, and the rest of the pipeline (crop, measure, bake) would not change.
 */

export interface Raster {
  width: number;
  height: number;
  /** RGBA, row by row. */
  data: Uint8ClampedArray;
}

export type RGB = [number, number, number];

const OPAQUE = 128;

export function createRaster(width: number, height: number): Raster {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

/** True when a noticeable share of the pixels is already transparent (a cutout PNG). */
export function hasTransparency(r: Raster, share = 0.02): boolean {
  let clear = 0;
  for (let i = 3; i < r.data.length; i += 4) if (r.data[i]! < 16) clear++;
  return clear / (r.width * r.height) > share;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** The background colour of a photo: the median of every pixel on its border, per channel. */
export function estimateBackground(r: Raster): RGB {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const take = (x: number, y: number): void => {
    const i = (y * r.width + x) * 4;
    rs.push(r.data[i]!);
    gs.push(r.data[i + 1]!);
    bs.push(r.data[i + 2]!);
  };
  for (let x = 0; x < r.width; x++) {
    take(x, 0);
    take(x, r.height - 1);
  }
  for (let y = 1; y < r.height - 1; y++) {
    take(0, y);
    take(r.width - 1, y);
  }
  return [median(rs), median(gs), median(bs)];
}

/**
 * A copy of the raster with the background made transparent: every pixel within `tolerance` (RGB distance) of
 * the background colour that can be reached from the border without crossing the garment.
 */
export function removeBackground(r: Raster, tolerance = 36): Raster {
  const out: Raster = { width: r.width, height: r.height, data: new Uint8ClampedArray(r.data) };
  const [br, bg, bb] = estimateBackground(r);
  const near = (i: number): boolean => Math.hypot(r.data[i]! - br, r.data[i + 1]! - bg, r.data[i + 2]! - bb) <= tolerance;

  const seen = new Uint8Array(r.width * r.height);
  const stack: number[] = [];
  const push = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= r.width || y >= r.height) return;
    const p = y * r.width + x;
    if (seen[p] || !near(p * 4)) return;
    seen[p] = 1;
    stack.push(p);
  };
  for (let x = 0; x < r.width; x++) {
    push(x, 0);
    push(x, r.height - 1);
  }
  for (let y = 0; y < r.height; y++) {
    push(0, y);
    push(r.width - 1, y);
  }
  while (stack.length > 0) {
    const p = stack.pop()!;
    out.data[p * 4 + 3] = 0;
    const x = p % r.width;
    const y = (p - x) / r.width;
    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }
  return out;
}

export interface Bounds {
  x0: number;
  y0: number;
  /** Exclusive. */
  x1: number;
  y1: number;
}

/** The box around the opaque pixels, or null when there are none. */
export function opaqueBounds(r: Raster): Bounds | null {
  let x0 = r.width;
  let y0 = r.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      if (r.data[(y * r.width + x) * 4 + 3]! < OPAQUE) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

export function cropRaster(r: Raster, b: Bounds): Raster {
  const out = createRaster(b.x1 - b.x0, b.y1 - b.y0);
  for (let y = b.y0; y < b.y1; y++) {
    const from = (y * r.width + b.x0) * 4;
    out.data.set(r.data.subarray(from, from + out.width * 4), (y - b.y0) * out.width * 4);
  }
  return out;
}

/**
 * Median width in pixels of the opaque span (leftmost to rightmost opaque pixel) over the rows between the
 * fractions `from` and `to` of the height. Between the hem and just above it this is the width of the garment's
 * body, without the sleeves.
 */
export function rowSpanWidth(r: Raster, from: number, to: number): number {
  const widths: number[] = [];
  const y0 = Math.max(0, Math.floor(from * r.height));
  const y1 = Math.min(r.height, Math.max(y0 + 1, Math.ceil(to * r.height)));
  for (let y = y0; y < y1; y++) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < r.width; x++) {
      if (r.data[(y * r.width + x) * 4 + 3]! < OPAQUE) continue;
      if (left < 0) left = x;
      right = x;
    }
    if (left >= 0) widths.push(right - left + 1);
  }
  return widths.length === 0 ? 0 : median(widths);
}

/**
 * The garment's main colour in 0..1: the per-channel median of the opaque pixels in the middle of the body (so
 * that collar, sleeves and hem do not skew it, and a logo or print does not either). Falls back to every opaque
 * pixel, then to mid grey. Used for the sleeves, which the photo does not wrap onto.
 */
export function dominantColor(r: Raster): RGB {
  const histogram = (x0: number, y0: number, x1: number, y1: number): { bins: Uint32Array[]; n: number } => {
    const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    let n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * r.width + x) * 4;
        if (r.data[i + 3]! < OPAQUE) continue;
        bins[0]![r.data[i]!]!++;
        bins[1]![r.data[i + 1]!]!++;
        bins[2]![r.data[i + 2]!]!++;
        n++;
      }
    }
    return { bins, n };
  };
  let h = histogram(Math.floor(r.width * 0.3), Math.floor(r.height * 0.4), Math.ceil(r.width * 0.7), Math.ceil(r.height * 0.8));
  if (h.n === 0) h = histogram(0, 0, r.width, r.height);
  if (h.n === 0) return [0.5, 0.5, 0.5];
  const medianOf = (bins: Uint32Array): number => {
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += bins[v]!;
      if (seen * 2 >= h.n) return v / 255;
    }
    return 1;
  };
  return [medianOf(h.bins[0]!), medianOf(h.bins[1]!), medianOf(h.bins[2]!)];
}

export interface PreparedRaster {
  /** The cutout, cropped to the garment. */
  raster: Raster;
  /** Width of the garment's body just above the hem, in pixels. */
  hemWidthPx: number;
  color: RGB;
}

/** Cut the garment out (unless the photo already is a cutout), crop to it and measure it. Null when no garment was found. */
export function prepareRaster(r: Raster): PreparedRaster | null {
  const cut = hasTransparency(r) ? r : removeBackground(r);
  const bounds = opaqueBounds(cut);
  if (!bounds) return null;
  const raster = cropRaster(cut, bounds);
  const hemWidthPx = rowSpanWidth(raster, 0.88, 0.96) || raster.width;
  return { raster, hemWidthPx, color: dominantColor(raster) };
}
