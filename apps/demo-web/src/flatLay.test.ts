import { describe, expect, it } from 'vitest';
import { bakeSleeves, bodyPanel, readFlatLay, sleevePoint, type FlatLay, type LaidPhoto, type Pt } from './flatLay';
import { createRaster, type Raster } from './imageCutout';

type RGB = [number, number, number];

function fillPolygon(r: Raster, poly: Pt[], color: RGB): void {
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      let hit = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i]!;
        const [xj, yj] = poly[j]!;
        if (yi > y + 0.5 !== yj > y + 0.5 && x + 0.5 < ((xj - xi) * (y + 0.5 - yi)) / (yj - yi) + xi) hit = !hit;
      }
      if (!hit) continue;
      r.data.set([...color, 255], (y * r.width + x) * 4);
    }
  }
}

const BODY: RGB = [120, 120, 120];
const LEFT: RGB = [200, 40, 40]; // the sleeve on the left of the photo
const RIGHT: RGB = [40, 40, 200];

/**
 * A long-sleeved top laid flat, as in a shop photo: a body 200 px wide from y = 40 to y = 340 with sloping shoulders,
 * and sleeves angled down beside it, lying over its sides, ending in cuffs at y = 300 above the hem.
 */
function flatLay(sleeves = true): Raster {
  const r = createRaster(400, 360);
  fillPolygon(r, [[170, 40], [230, 40], [300, 80], [300, 340], [100, 340], [100, 80]], BODY);
  if (sleeves) {
    fillPolygon(r, [[100, 80], [130, 110], [95, 300], [45, 300]], LEFT);
    fillPolygon(r, [[300, 80], [270, 110], [305, 300], [355, 300]], RIGHT);
  }
  return r;
}

const at = (r: Raster, x: number, y: number): number[] => [...r.data.subarray((y * r.width + x) * 4, (y * r.width + x) * 4 + 3)];

describe('readFlatLay', () => {
  it('finds the collar, the hem, the centre line and the body width', () => {
    const lay = readFlatLay(flatLay())!;
    expect(lay.topY).toBe(40);
    expect(lay.hemY).toBe(339);
    expect(Math.abs(lay.centerX - 200)).toBeLessThanOrEqual(1);
    expect(Math.abs(lay.hemHalf - 100)).toBeLessThanOrEqual(1);
  });

  it('traces each sleeve from near the shoulder to the cuff along its top edge', () => {
    const lay = readFlatLay(flatLay())!;
    for (const side of ['left', 'right'] as const) {
      const edge = lay.sleeves[side]!.edge;
      const [sx, sy] = edge[0]!;
      const [ex, ey] = edge[edge.length - 1]!;
      expect(Math.abs(sx - 200)).toBeGreaterThan(80); // out by the body's side, not up by the collar
      expect(sy).toBeLessThan(140);
      expect(Math.abs(ey - 300)).toBeLessThan(8); // the cuff
      expect(Math.abs(ex - 200)).toBeGreaterThan(140);
    }
  });

  it('finds no sleeves on a sleeveless top', () => {
    const lay = readFlatLay(flatLay(false))!;
    expect(lay.sleeves.left).toBeNull();
    expect(lay.sleeves.right).toBeNull();
  });

  it('reads nothing from an empty raster', () => {
    expect(readFlatLay(createRaster(50, 50))).toBeNull();
  });

  it('places the sleeve strip on the sleeve', () => {
    const r = flatLay();
    const lay = readFlatLay(r)!;
    for (const [side, color] of [['left', LEFT], ['right', RIGHT]] as const) {
      for (const t of [0.3, 0.6, 0.9]) {
        const [x, y] = sleevePoint(lay, side, t, 0.15)!;
        expect(at(r, Math.round(x), Math.round(y))).toEqual(color);
      }
    }
  });
});

describe('bodyPanel', () => {
  it('replaces the sleeves lying over the body with the body', () => {
    const r = flatLay();
    const lay = readFlatLay(r)!;
    const panel = bodyPanel(r, lay);
    for (const [x, y] of [[110, 250], [290, 250], [105, 200], [200, 200]] as Array<[number, number]>) {
      expect(at(panel, x, y)).toEqual(BODY);
    }
  });

  it('fills the background beside the body, so nothing of it shows at the side seams', () => {
    const r = flatLay(false);
    const panel = bodyPanel(r, readFlatLay(r)!);
    expect(at(panel, 20, 200)).toEqual(BODY);
    expect(at(panel, 380, 330)).toEqual(BODY);
    expect(panel.data[(5 * panel.width + 5) * 4 + 3]).toBe(255);
  });
});

describe('bakeSleeves', () => {
  const photo = (r: Raster, lay: FlatLay): LaidPhoto => ({ raster: r, lay, color: [0, 1, 0] });

  it("wraps the front photo's sleeve round the front and the back photo's round the back, each on its own arm", () => {
    const front = flatLay();
    const back = flatLay();
    // tell the back's sleeves apart from the front's
    for (let i = 0; i < back.data.length; i += 4) if (back.data[i + 3]) back.data[i + 1] = 160;
    const tex = bakeSleeves(photo(front, readFlatLay(front)!), photo(back, readFlatLay(back)!), 64, 32);
    const texel = (u: number, v: number): number[] => at(tex, Math.floor(u * 63), Math.floor((1 - v) * 31));
    // the wearer's left sleeve (left half): a front view shows it on the right of the photo, a back view on the left
    expect(texel(0.125, 0.5)).toEqual(RIGHT); // front
    expect(texel(0.375, 0.5)).toEqual([LEFT[0], 160, LEFT[2]]); // back
    // the wearer's right sleeve (right half)
    expect(texel(0.625, 0.5)).toEqual(LEFT);
    expect(texel(0.875, 0.5)).toEqual([RIGHT[0], 160, RIGHT[2]]);
  });

  it('falls back to the main colour where a photo has no sleeve', () => {
    const plain = flatLay(false);
    const lay = readFlatLay(plain)!;
    const tex = bakeSleeves(photo(plain, lay), photo(plain, lay), 16, 8);
    expect(at(tex, 3, 3)).toEqual([0, 255, 0]);
  });
});
