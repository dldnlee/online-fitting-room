import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { armAngleRad, type BodyParams } from './bodyGeometry';
import { buildBodyModel, ringAt, ringPerimeter } from './bodyModel';
import { PART, SKIN_BASE_PARAMS, fitSkin, parseSkin, poseSkin, skinFor, registerSkin, type Skin, type SkinSex } from './skin';

function load(sex: SkinSex): Skin {
  const file = readFileSync(new URL(`../public/models/${sex}.glb`, import.meta.url));
  return parseSkin(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, sex);
}

const skins: Record<SkinSex, Skin> = { female: load('female'), male: load('male') };

/** Perimeter of the longest closed outline where the mesh crosses the plane at height y, and how many outlines there are. */
function slice(positions: Float32Array, indices: Uint32Array, y: number): { longest: number; outlines: number } {
  const key = (x: number, z: number): string => `${x.toFixed(3)},${z.toFixed(3)}`;
  const segments: Array<[string, string, number]> = [];
  for (let t = 0; t < indices.length; t += 3) {
    const crossing: Array<[number, number]> = [];
    for (let e = 0; e < 3; e++) {
      const a = indices[t + e]!;
      const b = indices[t + ((e + 1) % 3)]!;
      const ya = positions[a * 3 + 1]!;
      const yb = positions[b * 3 + 1]!;
      if ((ya - y) * (yb - y) < 0) {
        const f = (y - ya) / (yb - ya);
        crossing.push([positions[a * 3]! + (positions[b * 3]! - positions[a * 3]!) * f, positions[a * 3 + 2]! + (positions[b * 3 + 2]! - positions[a * 3 + 2]!) * f]);
      }
    }
    if (crossing.length === 2) {
      const [p, q] = crossing as [[number, number], [number, number]];
      segments.push([key(...p), key(...q), Math.hypot(p[0] - q[0], p[1] - q[1])]);
    }
  }
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let root = a;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(a, root);
    return root;
  };
  for (const [a, b] of segments) {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    parent.set(find(a), find(b));
  }
  const lengths = new Map<string, number>();
  for (const [a, , length] of segments) lengths.set(find(a), (lengths.get(find(a)) ?? 0) + length);
  return { longest: Math.max(0, ...lengths.values()), outlines: lengths.size };
}

const bodies = (sex: SkinSex): Array<[string, BodyParams]> => {
  const b = SKIN_BASE_PARAMS[sex];
  return [
    ['the base body', b],
    ['a bigger build', { ...b, chest: b.chest + 12, waist: b.waist + 14, hip: b.hip + 14, thigh: b.thigh + 8 }],
    ['a slim build', { ...b, chest: b.chest - 8, waist: b.waist - 10, hip: b.hip - 10, thigh: b.thigh - 8 }],
    ['a tall body with long legs', { ...b, heightCm: b.heightCm + 15, legLength: (b.legLength ?? 0) + 10 }],
    ['a short body', { ...b, heightCm: b.heightCm - 15, legLength: (b.legLength ?? 0) - 8 }],
    ['very wide hips and thighs', { ...b, hip: b.hip + 30, thigh: b.thigh + 18 }],
  ];
};

describe.each(['female', 'male'] as const)('the %s skin', (sex) => {
  const skin = skins[sex];

  it('is one closed surface: every edge is shared by exactly two triangles, in one piece', () => {
    const uses = new Map<number, number>();
    const edge = (a: number, b: number): void => {
      const k = a < b ? a * skin.count + b : b * skin.count + a;
      uses.set(k, (uses.get(k) ?? 0) + 1);
    };
    for (let t = 0; t < skin.indices.length; t += 3) {
      edge(skin.indices[t]!, skin.indices[t + 1]!);
      edge(skin.indices[t + 1]!, skin.indices[t + 2]!);
      edge(skin.indices[t + 2]!, skin.indices[t]!);
    }
    expect([...uses.values()].filter((n) => n !== 2)).toEqual([]);
    // connected: flood from vertex 0
    const next = new Map<number, number[]>();
    for (let t = 0; t < skin.indices.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = skin.indices[t + e]!;
        const b = skin.indices[t + ((e + 1) % 3)]!;
        (next.get(a) ?? next.set(a, []).get(a)!).push(b);
        (next.get(b) ?? next.set(b, []).get(b)!).push(a);
      }
    }
    const seen = new Set<number>([skin.indices[0]!]);
    const stack = [skin.indices[0]!];
    while (stack.length) for (const n of next.get(stack.pop()!)!) if (!seen.has(n)) (seen.add(n), stack.push(n));
    expect(seen.size).toBe(skin.count);
  });

  it('has vertices on every part of the ring model, and a smoothing weight between 0 and 1 for each', () => {
    for (const part of Object.values(PART)) expect(skin.part.filter((p) => p === part).length).toBeGreaterThan(500);
    expect(Math.min(...skin.band)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...skin.band)).toBeLessThanOrEqual(1);
    expect(skin.smooth.length).toBeGreaterThan(100); // there are joints, so something is smoothed
    expect(skin.smooth.length).toBeLessThan(skin.count / 4); // and only round the joints
  });

  it('puts every vertex back where Blender had it, on the rings of the base body', () => {
    let worst = 0;
    let off = 0;
    for (let v = 0; v < skin.count; v++) {
      const d = Math.hypot(skin.base[v * 3]! - skin.rest[v * 3]!, skin.base[v * 3 + 1]! - skin.rest[v * 3 + 1]!, skin.base[v * 3 + 2]! - skin.rest[v * 3 + 2]!);
      worst = Math.max(worst, d);
      if (d > 0.005) off++;
    }
    expect(worst).toBeLessThan(0.6); // a few vertices past the very end of a part (the smoothing moved them) are put on it
    expect(off).toBeLessThan(skin.count / 200);
  });

  it('is exactly the Blender mesh for the base body, however the smoothing goes', () => {
    const p = SKIN_BASE_PARAMS[sex];
    const fitted = fitSkin(skin, buildBodyModel(p), armAngleRad(p));
    for (let i = 0; i < fitted.length; i++) expect(Math.abs(fitted[i]! - skin.rest[i]!)).toBeLessThan(1e-3);
  });

  describe.each(bodies(sex))('on %s', (_, p) => {
    const model = buildBodyModel(p);
    const heights = new Float32Array(skin.count);
    const positions = fitSkin(skin, model, armAngleRad(p), heights);

    it('has the ring model\'s girth wherever the torso stands alone, so the sliders stay exact', () => {
      // from above the pelvis to below the armpits, where the arms join the outline (and the outline stops being the torso's)
      for (let y = model.torso[0]!.y + 14; y <= model.pivot.y - 12; y += 3) {
        const ring = ringAt(model.torso, y);
        const outline = slice(positions, skin.indices, y);
        expect(Math.abs(outline.longest / ringPerimeter(ring.r) - 1)).toBeLessThan(0.012);
      }
    });

    it('stays one surface: no triangle grows past the longest one of the base mesh, nothing is NaN', () => {
      let longest = 0;
      for (let t = 0; t < skin.indices.length; t += 3) {
        for (let e = 0; e < 3; e++) {
          const a = skin.indices[t + e]!;
          const b = skin.indices[t + ((e + 1) % 3)]!;
          const length = Math.hypot(positions[a * 3]! - positions[b * 3]!, positions[a * 3 + 1]! - positions[b * 3 + 1]!, positions[a * 3 + 2]! - positions[b * 3 + 2]!);
          longest = Math.max(longest, length);
        }
      }
      expect(Number.isFinite(longest)).toBe(true);
      expect(longest).toBeLessThan(14); // the caps' fans are the long ones: about 10 cm from a ring's centre to its edge
    });

    it('reaches from the floor to the crown: the figure is as tall as the body says', () => {
      let lo = Infinity;
      let hi = -Infinity;
      for (let v = 0; v < skin.count; v++) {
        lo = Math.min(lo, positions[v * 3 + 1]!);
        hi = Math.max(hi, positions[v * 3 + 1]!);
      }
      expect(Math.abs(lo)).toBeLessThan(0.6);
      const crown = model.head.rings[model.head.rings.length - 1]!.y;
      expect(Math.abs(hi - crown)).toBeLessThan(0.6);
    });

    it('keeps the arms where the model hangs them: the hands are the lowest part of an arm', () => {
      for (const side of [PART.armL, PART.armR]) {
        let lowest = Infinity;
        let at = 0;
        for (let v = 0; v < skin.count; v++) {
          if (skin.part[v] === side && heights[v]! < lowest) {
            lowest = heights[v]!;
            at = v;
          }
        }
        // the lowest point of an arm is its fingertip, below the shoulder pivot by the arm's length and a hand
        const sleeve = p.sleeve ?? 0.335 * p.heightCm;
        expect(lowest).toBeLessThan(-sleeve);
        expect(positions[at * 3 + 1]!).toBeLessThan(model.pivot.y - 0.8 * sleeve); // swung out a little, not folded up
      }
    });
  });

  it('puts the vertices of a part where its rings are, whatever those rings are (a posed copy of the rings, one by one)', () => {
    const p = bodies(sex)[1]![1];
    const model = buildBodyModel(p);
    const out = new Float32Array(skin.count * 3);
    poseSkin(skin, model, armAngleRad(p), out);
    // every torso vertex lies on or inside the ring outline at its height, or just outside it where the smoothing filled a
    // joint (the armpit, the crotch) by up to two centimetres
    for (let v = 0; v < skin.count; v++) {
      if (skin.part[v] !== PART.torso) continue;
      const ring = ringAt(model.torso, out[v * 3 + 1]!);
      const rho = Math.hypot(out[v * 3]! - ring.cx, out[v * 3 + 2]! - ring.cz);
      const angle = Math.atan2(out[v * 3 + 2]! - ring.cz, out[v * 3]! - ring.cx);
      const k = ((((angle / (2 * Math.PI)) % 1) + 1) % 1) * 64;
      const r = ring.r[Math.floor(k) % 64]! * (1 - (k % 1)) + ring.r[(Math.floor(k) + 1) % 64]! * (k % 1);
      expect(rho).toBeLessThan(r + 2.2);
    }
  });
});

describe('choosing a skin', () => {
  it('gives the male body the male skin and every other body the female one', () => {
    registerSkin('female', skins.female);
    registerSkin('male', skins.male);
    expect(skinFor('male')).toBe(skins.male);
    expect(skinFor('female')).toBe(skins.female);
    expect(skinFor('unspecified')).toBe(skins.female);
    expect(skinFor(undefined)).toBe(skins.female);
    registerSkin('female', undefined);
    registerSkin('male', undefined);
    expect(skinFor('male')).toBeUndefined();
  });

  it('follows a body between the sexes as closely as it follows the other two (same rings, same girths)', () => {
    const p: BodyParams = { ...SKIN_BASE_PARAMS.female, sex: 'unspecified' };
    const model = buildBodyModel(p);
    const positions = fitSkin(skins.female, model, armAngleRad(p));
    const y = model.torso[0]!.y + 18;
    const outline = slice(positions, skins.female.indices, y);
    expect(Math.abs(outline.longest / ringPerimeter(ringAt(model.torso, y).r) - 1)).toBeLessThan(0.012);
  });
});
