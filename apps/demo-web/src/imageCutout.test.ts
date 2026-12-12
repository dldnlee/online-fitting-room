import { describe, expect, it } from 'vitest';
import {
  createRaster,
  cropRaster,
  dominantColor,
  estimateBackground,
  hasTransparency,
  opaqueBounds,
  prepareRaster,
  removeBackground,
  rowSpanWidth,
  type Raster,
  type RGB,
} from './imageCutout';

type RGBA = [number, number, number, number];

function paint(width: number, height: number, fn: (x: number, y: number) => RGBA): Raster {
  const r = createRaster(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) r.data.set(fn(x, y), (y * width + x) * 4);
  }
  return r;
}

const WHITE: RGBA = [255, 255, 255, 255];
const BLUE: RGBA = [30, 80, 200, 255];
const CLEAR: RGBA = [0, 0, 0, 0];
const alphaAt = (r: Raster, x: number, y: number): number => r.data[(y * r.width + x) * 4 + 3]!;

/**
 * A flat-lay T-shirt, 100 x 120: sleeves spread wide across the top rows (x 0..99, y 10..40), a body below
 * (x 30..69, y 10..109), a white spot inside the body, on a white background.
 */
function flatLay(background: RGBA = WHITE, garment: RGBA = BLUE): Raster {
  return paint(100, 120, (x, y) => {
    const sleeve = y >= 10 && y < 40 && x >= 0 && x < 100;
    const torso = y >= 10 && y < 110 && x >= 30 && x < 70;
    const spot = x >= 45 && x < 55 && y >= 50 && y < 60;
    return (sleeve || torso) && !spot ? garment : background;
  });
}

describe('estimateBackground', () => {
  it('is the colour that dominates the border', () => {
    expect(estimateBackground(flatLay())).toEqual([255, 255, 255]);
    expect(estimateBackground(flatLay([240, 235, 230, 255]))).toEqual([240, 235, 230]);
  });
});

describe('hasTransparency', () => {
  it('tells a cutout from a photo', () => {
    expect(hasTransparency(flatLay())).toBe(false);
    expect(hasTransparency(flatLay(CLEAR))).toBe(true);
  });
});

describe('removeBackground', () => {
  const cut = removeBackground(flatLay());

  it('makes the background around the garment transparent, and keeps the garment', () => {
    expect(alphaAt(cut, 0, 0)).toBe(0);
    expect(alphaAt(cut, 99, 119)).toBe(0);
    expect(alphaAt(cut, 10, 119)).toBe(0);
    expect(alphaAt(cut, 50, 30)).toBe(255);
    expect(alphaAt(cut, 40, 100)).toBe(255);
  });

  it('keeps a white spot that is inside the garment (it cannot be reached from the border)', () => {
    expect(alphaAt(cut, 50, 55)).toBe(255);
  });

  it('leaves the input untouched and the colours of the garment unchanged', () => {
    const original = flatLay();
    const copy = removeBackground(original);
    expect(original.data[3]).toBe(255);
    const i = (30 * original.width + 50) * 4;
    expect([...copy.data.subarray(i, i + 3)]).toEqual([30, 80, 200]);
  });

  it('tolerates a slightly noisy background', () => {
    const clean = flatLay();
    const noisy = paint(100, 120, (x, y) => {
      const base = clean.data.subarray((y * 100 + x) * 4, (y * 100 + x) * 4 + 4);
      return base[0] === 255 ? [250 + ((x * 7 + y * 3) % 6), 250, 252, 255] : [base[0]!, base[1]!, base[2]!, 255];
    });
    expect(alphaAt(removeBackground(noisy), 2, 2)).toBe(0);
    expect(alphaAt(removeBackground(noisy), 50, 30)).toBe(255);
  });

  it('removes everything when the garment is the colour of its background (a known limit)', () => {
    expect(opaqueBounds(removeBackground(flatLay(WHITE, WHITE)))).toBeNull();
  });
});

describe('opaqueBounds and cropRaster', () => {
  const cut = removeBackground(flatLay());

  it('finds the box around the garment', () => {
    expect(opaqueBounds(cut)).toEqual({ x0: 0, y0: 10, x1: 100, y1: 110 });
    expect(opaqueBounds(createRaster(4, 4))).toBeNull();
  });

  it('crops to that box', () => {
    const b = opaqueBounds(cut)!;
    const c = cropRaster(cut, b);
    expect([c.width, c.height]).toEqual([100, 100]);
    expect(alphaAt(c, 50, 0)).toBe(255); // was row 10
    expect(alphaAt(c, 0, 99)).toBe(0); // the bottom-left corner is background
  });
});

describe('rowSpanWidth', () => {
  const c = cropRaster(removeBackground(flatLay()), { x0: 0, y0: 10, x1: 100, y1: 110 });

  it('measures the body without the sleeves near the hem, and the sleeves across the top', () => {
    expect(rowSpanWidth(c, 0.88, 0.96)).toBe(40);
    expect(rowSpanWidth(c, 0, 0.1)).toBe(100);
  });

  it('is 0 for an empty raster', () => {
    expect(rowSpanWidth(createRaster(10, 10), 0, 1)).toBe(0);
  });
});

describe('dominantColor', () => {
  it('is the garment colour in 0..1, ignoring the background and a white logo on the garment', () => {
    // flatLay() has a white spot inside the body: a mean would be pulled towards white, a median is not
    const [r, g, b] = dominantColor(removeBackground(flatLay()));
    expect(r).toBeCloseTo(30 / 255, 2);
    expect(g).toBeCloseTo(80 / 255, 2);
    expect(b).toBeCloseTo(200 / 255, 2);
  });

  it('is mid grey when there is no garment', () => {
    expect(dominantColor(createRaster(4, 4))).toEqual([0.5, 0.5, 0.5]);
  });
});

describe('prepareRaster', () => {
  it('cuts out, crops and measures a photo', () => {
    const p = prepareRaster(flatLay())!;
    expect([p.raster.width, p.raster.height]).toEqual([100, 100]);
    expect(p.hemWidthPx).toBe(40);
    const color: RGB = p.color;
    expect(color[2]).toBeGreaterThan(color[0]);
  });

  it('uses a cutout PNG as it is', () => {
    const p = prepareRaster(flatLay(CLEAR))!;
    expect([p.raster.width, p.raster.height]).toEqual([100, 100]);
    // the white spot is part of a cutout garment's own pixels only if it was painted opaque: here it is background
    expect(alphaAt(p.raster, 50, 45)).toBe(0);
  });

  it('is null when no garment is found', () => {
    expect(prepareRaster(flatLay(WHITE, WHITE))).toBeNull();
    expect(prepareRaster(createRaster(8, 8))).toBeNull();
  });
});
