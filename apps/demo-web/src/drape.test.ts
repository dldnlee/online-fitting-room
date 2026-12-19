import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { BodyParams } from './bodyGeometry';
import { SkinField, drape } from './drape';
import { CHEST_BELOW_NECK, SHELL_HALF_SEGMENTS, SLEEVE_RADIAL } from './garment';
import { parseMorph, type MorphData, type MorphSex } from './morphData';
import { MorphScene, type DressedBody } from './morphScene';
import { subdividePositions } from './subdivide';
import { MorphBody } from './morphBody';

function load(sex: MorphSex): MorphData {
  const b = readFileSync(new URL(`../public/models/${sex}.morph.bin`, import.meta.url));
  return parseMorph(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

const SLOW = { timeout: 60_000 };

describe('drape on its own', () => {
  // a floor facing up at y = 0, a vertex every centimetre (the skin is found by its vertices)
  const floor = (() => {
    const side = 41;
    const positions = new Float32Array(side * side * 3);
    const triangles: number[] = [];
    for (let i = 0; i < side; i++) {
      for (let j = 0; j < side; j++) {
        positions.set([i - 20, 0, j - 20], (i * side + j) * 3);
        if (i < side - 1 && j < side - 1) {
          const a = i * side + j;
          triangles.push(a, a + 1, a + side, a + 1, a + side + 1, a + side);
        }
      }
    }
    return { positions, triangles };
  })();
  /** A square of cloth of side 20 cm, n x n vertices, at height y. */
  function square(n: number, y: number): { positions: Float32Array; indices: Uint32Array } {
    const positions = new Float32Array(n * n * 3);
    const indices: number[] = [];
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        positions.set([-10 + (20 * i) / (n - 1), y, -10 + (20 * j) / (n - 1)], (i * n + j) * 3);
        if (i < n - 1 && j < n - 1) {
          const a = i * n + j;
          indices.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
        }
      }
    }
    return { positions, indices: Uint32Array.from(indices) };
  }

  it('lets cloth fall and come to rest on a surface, without passing into it', () => {
    const [out] = drape([square(6, 1.5)], floor, { frames: 40, thickness: 0.4 });
    for (let i = 1; i < out!.length; i += 3) {
      expect(out![i]).toBeGreaterThan(0.35);
      expect(out![i]).toBeLessThan(1.2);
    }
  });

  it('keeps pinned vertices where they are, and the cloth hangs from them without stretching', () => {
    const cloth = square(6, 30);
    const [out] = drape([{ ...cloth, pinned: [0, 1, 2, 3, 4, 5] }], floor, { frames: 60 });
    for (let v = 0; v < 6; v++) for (let c = 0; c < 3; c++) expect(out![v * 3 + c]).toBe(cloth.positions[v * 3 + c]);
    // it swung down: the free edge is now below the pinned one, about one side's length (20 cm) down at most
    const drop = 30 - out![(5 * 6 + 3) * 3 + 1]!;
    expect(drop).toBeGreaterThan(10);
    expect(drop).toBeLessThan(20 * 1.04);
  });

  it('sews pieces whose edge vertices meet into one cloth', () => {
    const a = square(3, 10);
    const b = { positions: Float32Array.from(a.positions), indices: a.indices };
    for (let i = 0; i < b.positions.length; i += 3) b.positions[i]! += 20; // b's left edge is a's right edge
    const [oa, ob] = drape([a, b], floor, { frames: 20 });
    for (let j = 0; j < 3; j++) {
      const va = (2 * 3 + j) * 3; // a's right column
      const vb = j * 3; // b's left column
      for (let c = 0; c < 3; c++) expect(oa![va + c]).toBe(ob![vb + c]);
    }
  });
});

describe('a garment draped on the body', () => {
  let scene: MorphScene;
  let skinOf: (d: DressedBody) => SkinField;
  const p: BodyParams = { heightCm: 165, sex: 'female', chest: 86, waist: 70, hip: 93, thigh: 53 };
  const tee = { chest: 110, shoulder: 52, length: 70, sleeveLength: 57 };

  beforeAll(() => {
    const female = load('female');
    scene = new MorphScene({ female, male: load('male') });
    const body = new MorphBody(female);
    skinOf = (d) => {
      const fine = subdividePositions(body.sub, d.coarse);
      return new SkinField({ positions: fine, triangles: body.sub.triangles }, [-80, 0, -50], [80, 180, 50]);
    };
  }, 60_000);

  it('rests outside the skin, hangs from the neckline, and does not stretch as it hangs', SLOW, () => {
    const t0 = performance.now();
    const dressed = scene.dress(p, tee);
    const ms = performance.now() - t0;
    const g = dressed.garment!;
    const skin = skinOf(dressed);
    const insideShare = (positions: Float32Array, upTo = positions.length / 3): number => {
      let inside = 0;
      for (let v = 0; v < upTo; v++) {
        const s = skin.above(positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!);
        if (s && s.d < 0) inside++;
      }
      return inside / upTo;
    };
    expect(insideShare(g.front.positions)).toBeLessThan(0.002);
    expect(insideShare(g.back.positions)).toBeLessThan(0.002);
    // the sleeve below its cap (the cap is held as cut, and closes over the shoulder under the body's cloth)
    const per = SLEEVE_RADIAL + 1;
    const rings = Math.floor((g.sleeves.positions.length / 6 - 1) / per);
    expect(insideShare(g.sleeves.positions, (rings - 6) * per)).toBeLessThan(0.01);
    // cloth does not stretch as it hangs: the hem is no lower than it was cut (a little higher, where the bust takes up
    // some of the length)
    const cut = scene.dress(p, tee, false).garment!;
    const hemY = (positions: Float32Array): number => {
      let sum = 0;
      for (let k = 0; k <= SHELL_HALF_SEGMENTS; k++) sum += positions[k * 3 + 1]!;
      return sum / (SHELL_HALF_SEGMENTS + 1);
    };
    const drop = hemY(cut.front.positions) - hemY(g.front.positions);
    expect(drop).toBeGreaterThan(-3);
    expect(drop).toBeLessThan(0.5);
    expect(ms).toBeLessThan(5000);
  });

  it('keeps a sleeve as wide as it was cut, gathered at most a little', SLOW, () => {
    const girths = (positions: Float32Array): number[] => {
      const per = SLEEVE_RADIAL + 1;
      const out: number[] = [];
      for (let r = 2; r < 20; r += 4) {
        let g = 0;
        for (let k = 0; k < SLEEVE_RADIAL; k++) {
          const a = (r * per + k) * 3;
          const b = (r * per + k + 1) * 3;
          g += Math.hypot(positions[a]! - positions[b]!, positions[a + 1]! - positions[b + 1]!, positions[a + 2]! - positions[b + 2]!);
        }
        out.push(g);
      }
      return out;
    };
    const cut = girths(scene.dress(p, tee, false).garment!.sleeves.positions);
    const draped = girths(scene.dress(p, tee).garment!.sleeves.positions);
    draped.forEach((g, i) => expect(g).toBeLessThan(cut[i]! * 1.35));
  });

  it('is the same size of cloth on a bigger body, as long as the body fits in it', SLOW, () => {
    const per = SHELL_HALF_SEGMENTS + 1;
    // the cloth's length round the garment's chest line: along the front panel's row and the back's
    const chestRound = (q: BodyParams): number => {
      const cut = scene.dress(q, tee, false).garment!;
      const rows = cut.front.positions.length / 3 / per;
      const neckY = cut.front.positions[((rows - 1) * per) * 3 + 1]!;
      let row = 0;
      for (let r = 0; r < rows; r++) {
        if (Math.abs(cut.front.positions[r * per * 3 + 1]! - (neckY - CHEST_BELOW_NECK)) < 1e-3) row = r;
      }
      const g = scene.dress(q, tee).garment!;
      let round = 0;
      for (const panel of [g.front.positions, g.back.positions]) {
        for (let k = 0; k < SHELL_HALF_SEGMENTS; k++) {
          const a = (row * per + k) * 3;
          const b = a + 3;
          round += Math.hypot(panel[a]! - panel[b]!, panel[a + 1]! - panel[b + 1]!, panel[a + 2]! - panel[b + 2]!);
        }
      }
      return round;
    };
    const slim = chestRound(p);
    const fuller = chestRound({ ...p, chest: 98, waist: 84, hip: 100, thigh: 58 });
    expect(slim).toBeGreaterThan(tee.chest * 0.96);
    expect(slim).toBeLessThan(tee.chest * 1.03);
    expect(Math.abs(fuller - slim)).toBeLessThan(tee.chest * 0.02);
  });

  it('drapes the same body and size the same way every time, with the sleeves mirrored', SLOW, () => {
    const a = scene.dress(p, tee).garment!;
    const b = scene.dress(p, tee).garment!;
    // (the body is solved warm from the last one, so it may differ in the last decimals, and the cloth a few mm)
    let most = 0;
    for (let i = 0; i < a.front.positions.length; i++) most = Math.max(most, Math.abs(a.front.positions[i]! - b.front.positions[i]!));
    expect(most).toBeLessThan(0.5);
    const n = a.sleeves.positions.length / 6;
    for (const i of [0, n >> 1, n - 1]) {
      expect(a.sleeves.positions[(n + i) * 3]).toBeCloseTo(-a.sleeves.positions[i * 3]!, 5);
      expect(a.sleeves.positions[(n + i) * 3 + 2]).toBeCloseTo(a.sleeves.positions[i * 3 + 2]!, 5);
    }
  });
});
