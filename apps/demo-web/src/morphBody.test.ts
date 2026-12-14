import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { BodyParams } from './bodyGeometry';
import { ringAt } from './bodyModel';
import { PartTriangles, jointsOf, levelsOf, meshBodyModel, standOnFloor } from './meshModel';
import { MEASURES, MorphBody, type MeasureKey } from './morphBody';
import { MPART, parseMorph, type MorphData, type MorphSex } from './morphData';
import { MorphScene } from './morphScene';
import { ringPerimeter } from './ringMath';
import { subdividePositions } from './subdivide';

function load(sex: MorphSex): MorphData {
  const b = readFileSync(new URL(`../public/models/${sex}.morph.bin`, import.meta.url));
  return parseMorph(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

const SLOW = { timeout: 60_000 };

/** Bodies the sliders can make: an average one, a large one, a small one, and a tall one. */
function bodies(sex: MorphSex): BodyParams[] {
  return [
    { sex, heightCm: 165, chest: 86, waist: 71, hip: 93, thigh: 54, shoulder: 39, sleeve: 53, backLength: 38, legLength: 95 },
    { sex, heightCm: 165, chest: 122, waist: 112, hip: 132, thigh: 74, shoulder: 39, sleeve: 53, backLength: 38, legLength: 95 },
    { sex, heightCm: 158, chest: 72, waist: 56, hip: 80, thigh: 44, shoulder: 36, sleeve: 51, backLength: 37, legLength: 90 },
    { sex, heightCm: 188, chest: 98, waist: 82, hip: 100, thigh: 58, shoulder: 46, sleeve: 62, backLength: 45, legLength: 108 },
  ];
}

function target(p: BodyParams, key: MeasureKey): number | undefined {
  if (key === 'height') return p.heightCm;
  if (key === 'upperArm' || key === 'neck' || key === 'calf') return p.parts?.[key];
  return p[key];
}

describe.each(['female', 'male'] as const)('the %s blend-shape body', (sex) => {
  let data: MorphData;
  let body: MorphBody;
  beforeAll(() => {
    data = load(sex);
    body = new MorphBody(data);
  }, 60_000);

  it('meets every slider measurement, from small to large bodies', SLOW, () => {
    for (const p of bodies(sex)) {
      const s = body.solve(p);
      for (const key of MEASURES) {
        const want = target(p, key);
        if (want === undefined) continue;
        expect(Math.abs(s.measured[key] - want), `${key} of ${JSON.stringify(p)}`).toBeLessThan(0.1);
      }
      expect(s.x.every(Number.isFinite)).toBe(true);
    }
  });

  it('sets the part girths too when they are given', SLOW, () => {
    const parts = sex === 'female' ? { upperArm: 31, neck: 34, calf: 38 } : { upperArm: 33, neck: 39, calf: 39 };
    const s = body.solve({ ...bodies(sex)[0]!, parts });
    expect(s.measured.upperArm).toBeCloseTo(parts.upperArm, 1);
    expect(s.measured.neck).toBeCloseTo(parts.neck, 1);
    expect(s.measured.calf).toBeCloseTo(parts.calf, 1);
  });

  it('keeps the girths when a shape control moves, and changes the shape', SLOW, () => {
    const p = bodies(sex)[0]!;
    const plain = body.solve(p);
    const strong = body.solve({ ...p, shape: { muscle: 1 } });
    const muscle = body.unknownKeys.indexOf('muscle');
    expect(strong.x[muscle]! - plain.x[muscle]!).toBeGreaterThan(0.5);
    for (const key of ['chest', 'waist', 'hip', 'thigh'] as const) expect(strong.measured[key]).toBeCloseTo(p[key], 1);
  });

  it('stays sane when the lengths cannot all be met (a short body with long back and legs)', SLOW, () => {
    const p: BodyParams = { ...bodies(sex)[0]!, heightCm: 150, backLength: 55, legLength: 125 };
    const s = body.solve(p);
    expect(s.x.every(Number.isFinite)).toBe(true);
    expect(s.error).toBeGreaterThan(1); // it says it could not
    // the girths, which could be met alone, are still all but met
    for (const key of ['chest', 'waist', 'hip', 'thigh'] as const) expect(Math.abs(s.measured[key] - p[key])).toBeLessThan(0.5);
  });

  it('follows a slider drag from the previous solution without retaking much', SLOW, () => {
    const p = bodies(sex)[0]!;
    let s = body.solve(p);
    for (let waist = p.waist; waist <= p.waist + 4; waist += 0.5) {
      s = body.solve({ ...p, waist }, s);
      expect(s.measured.waist).toBeCloseTo(waist, 1);
    }
    expect(body.stats.jacobians).toBeLessThanOrEqual(3);
  });

  it('is cut into rings whose girths are the solved ones', SLOW, () => {
    const p = bodies(sex)[0]!;
    const s = body.solve(p);
    const coarse = body.positions(s.x);
    standOnFloor(data, coarse);
    const levels = levelsOf(data, coarse);
    const joints = jointsOf(data, coarse, Math.exp(s.x[s.x.length - 1]!));
    const fine = subdividePositions(body.sub, coarse);
    const model = meshBodyModel(data, new PartTriangles(body.sub, body.finePart), fine, levels, joints, s.measured);
    expect(levels.crown).toBeCloseTo(p.heightCm, 0);
    expect(ringPerimeter(ringAt(model.torso, levels.waist).r)).toBeCloseTo(p.waist, 0);
    expect(ringPerimeter(ringAt(model.torso, levels.hip).r)).toBeCloseTo(p.hip, 0);
    // the arm's rings run from below the wrist up to the shoulder joint, in the arm's own frame
    expect(model.armL[0]!.y).toBeLessThan(-model.armLength!);
    const top = model.armL[model.armL.length - 1]!.y;
    expect(top).toBeLessThanOrEqual(0);
    expect(top).toBeGreaterThan(-1.6); // within a ring's spacing of the joint
    expect(model.armR.length).toBe(model.armL.length);
  });
});

describe('the scene the worker answers with', () => {
  let scene: MorphScene;
  beforeAll(() => {
    scene = new MorphScene({ female: load('female'), male: load('male') });
  }, 60_000);

  it('stands the body on the floor, arms clear of the garment, with a garment on both sides', SLOW, () => {
    const p = bodies('female')[0]!;
    const dressed = scene.dress(p, { chest: 100, waist: 96, hip: 100, length: 64 });
    let lowest = Infinity;
    for (let i = 1; i < dressed.coarse.length; i += 3) lowest = Math.min(lowest, dressed.coarse[i]!);
    expect(lowest).toBeGreaterThan(-0.5);
    expect(lowest).toBeLessThan(1);
    expect(dressed.swing).toBeGreaterThanOrEqual(0);
    const g = dressed.garment!;
    expect(g.front.positions.length).toBeGreaterThan(0);
    expect(g.back.positions.length).toBe(g.front.positions.length);
    // the two sleeves are mirror images
    const n = g.sleeves.positions.length / 6;
    for (const i of [0, n >> 1, n - 1]) {
      expect(g.sleeves.positions[(n + i) * 3]).toBeCloseTo(-g.sleeves.positions[i * 3]!, 5);
      expect(g.sleeves.positions[(n + i) * 3 + 1]).toBeCloseTo(g.sleeves.positions[i * 3 + 1]!, 5);
    }
  });

  it('dresses an unspecified sex as a blend of the two', SLOW, () => {
    const p = { ...bodies('female')[0]!, sex: 'unspecified' as const };
    const dressed = scene.dress(p, null);
    expect(dressed.error).toBeLessThan(0.1);
    expect(dressed.garment).toBeNull();
  });

  it('shares one topology between the bodies, with every fine vertex in a body part', () => {
    const t = scene.topology();
    expect(t.finePart.length).toBe(t.fineCount);
    expect(Math.max(...t.finePart)).toBeLessThanOrEqual(MPART.legR);
    expect(t.triangles.length % 3).toBe(0);
  });
});
