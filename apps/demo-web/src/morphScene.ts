/**
 * EVERYTHING A SLIDER CHANGE COSTS, IN ONE PLACE (pure maths; runs in a worker, see morphWorker.ts).
 *
 * Body parameters (and the garment's size, if one is worn) in; out, the posed body's vertices and the garment's
 * meshes, ready to draw: the solve (morphBody.ts), the stance (feet on the floor, arms swung clear of the hips or the
 * garment), the ring model cut from the surface, and the garment cut to it (garment.ts). The main thread then only
 * eases what it shows towards this and draws it (mannequin.ts).
 */
import type { BodyParams } from './bodyGeometry';
import { buildShellEdges, buildShellHalf, buildSleeve, topFrame, type GarmentSpec, type ShellMesh, type TubeMesh } from './garment';
import { PartTriangles, bodyOutlineFn, jointsOf, levelsOf, meshBodyModel, standOnFloor, swingArms, swingNeeded, type Joints, type Levels } from './meshModel';
import { MorphBody, type Measurements, type MorphSolution } from './morphBody';
import { blendMorph, type MorphData, type MorphSex } from './morphData';
import { subdividePositions, type Subdivision } from './subdivide';
import type { Ring } from './bodyModel';

export type SceneSex = MorphSex | 'unspecified';

export interface DressedGarment {
  /** What the panel textures are baked for (garmentImage.ts's TextureFrame). */
  texture: { texWidthCm: number; lengthCm: number; hemFlatWidthCm: number };
  front: ShellMesh;
  frontEdges: ShellMesh;
  back: ShellMesh;
  backEdges: ShellMesh;
  /** Both sleeves, in body coordinates. */
  sleeves: TubeMesh;
}

export interface DressedBody {
  sex: SceneSex;
  /** Posed coarse vertices, cm (x left, y up from the floor, z front). */
  coarse: Float32Array;
  levels: Levels;
  joints: Joints;
  /** The arms' extra swing, radians. */
  swing: number;
  measured: Measurements;
  /** Largest miss of a slider measurement, cm (0 when every slider value could be met). */
  error: number;
  garment: DressedGarment | null;
}

/** The topology the main thread needs to draw any of the bodies (they all share it). */
export interface SceneTopology {
  coarseCount: number;
  fineCount: number;
  offsets: Uint32Array;
  indices: Uint32Array;
  weights: Float32Array;
  triangles: Uint32Array;
  /** Body part of each fine vertex (morphData's MPART). */
  finePart: Uint8Array;
}

/** How close the hand and forearm may come to the bare body, and to a garment, cm. */
const BODY_CLEARANCE = 0.3;
const GARMENT_CLEARANCE = 0.9;

interface Entry {
  data: MorphData;
  body: MorphBody;
  parts: PartTriangles;
  warm?: MorphSolution;
}

export class MorphScene {
  private readonly entries = new Map<SceneSex, Entry>();

  constructor(private readonly sources: Record<MorphSex, MorphData>) {}

  private entry(sex: SceneSex): Entry {
    let e = this.entries.get(sex);
    if (!e) {
      const data = sex === 'unspecified' ? blendMorph(this.sources.female, this.sources.male, 0.5) : this.sources[sex];
      const body = new MorphBody(data);
      e = { data, body, parts: new PartTriangles(body.sub, body.finePart) };
      this.entries.set(sex, e);
    }
    return e;
  }

  topology(): SceneTopology {
    const { body } = this.entry('female');
    const s: Subdivision = body.sub;
    return {
      coarseCount: s.coarseCount,
      fineCount: s.fineCount,
      offsets: s.offsets,
      indices: s.indices,
      weights: s.weights,
      triangles: s.triangles,
      finePart: body.finePart,
    };
  }

  dress(p: BodyParams, spec: GarmentSpec | null): DressedBody {
    const sex: SceneSex = p.sex ?? 'unspecified';
    const e = this.entry(sex);
    const { data, body } = e;
    const solution = body.solve(p, e.warm);
    e.warm = solution;
    const scale = Math.exp(solution.x[solution.x.length - 1]!);

    const coarse = body.positions(solution.x);
    standOnFloor(data, coarse);
    const levels = levelsOf(data, coarse);
    const joints = jointsOf(data, coarse, scale);
    const fine = subdividePositions(body.sub, coarse);
    const m = solution.measured;
    const model = meshBodyModel(data, e.parts, fine, levels, joints, { chest: m.chest, upperArm: m.upperArm, neck: m.neck, calf: m.calf });

    // the garment is cut to the body before the arms move (they hang outside it), then the arms swing clear of it
    const frame = spec ? topFrame(p, spec, model) : null;
    const outline = bodyOutlineFn(model);
    const clearOf = (y: number): Ring | null => {
      const ring = outline(y);
      if (!ring) return null;
      let r = ring.r.map((v) => v + BODY_CLEARANCE);
      if (frame && y >= frame.hemY && y <= frame.neckY) {
        const shell = ringsAt(frame.rings, y);
        // the shell's rings share the body outline's centre and angles (garment.ts's topFrame)
        if (shell) r = r.map((v, k) => Math.max(v, shell.r[k]! + GARMENT_CLEARANCE));
      }
      return { ...ring, r };
    };
    const swing = swingNeeded(data, coarse, joints, clearOf);
    swingArms(data, coarse, joints, swing);
    const posedJoints = jointsOf(data, coarse, scale);

    let garment: DressedGarment | null = null;
    if (spec) {
      // cut again on the body as it now stands: the shoulders moved a little with the arms, and the sleeves follow the
      // arms where they hang now
      const posedFine = subdividePositions(body.sub, coarse);
      const posedModel = meshBodyModel(data, e.parts, posedFine, levelsOf(data, coarse), posedJoints, {
        chest: m.chest,
        upperArm: m.upperArm,
        neck: m.neck,
        calf: m.calf,
      });
      const posedFrame = topFrame(p, spec, posedModel);
      garment = {
        texture: { texWidthCm: posedFrame.texWidthCm, lengthCm: posedFrame.lengthCm, hemFlatWidthCm: posedFrame.hemFlatWidthCm },
        front: buildShellHalf(posedFrame, 'front'),
        frontEdges: buildShellEdges(posedFrame, 'front'),
        back: buildShellHalf(posedFrame, 'back'),
        backEdges: buildShellEdges(posedFrame, 'back'),
        sleeves: sleevesInBody(buildSleeve(p, spec, posedModel), posedModel.armFrame, 0),
      };
    }

    return { sex, coarse, levels, joints: posedJoints, swing, measured: solution.measured, error: solution.error, garment };
  }
}

/** The ring of a stack at height y (linear between neighbours), or null outside it. */
function ringsAt(rings: readonly Ring[], y: number): Ring | null {
  if (rings.length === 0 || y < rings[0]!.y || y > rings[rings.length - 1]!.y) return null;
  let i = 0;
  while (i < rings.length - 2 && y > rings[i + 1]!.y) i++;
  const a = rings[i]!;
  const b = rings[i + 1] ?? a;
  const t = b.y === a.y ? 0 : (y - a.y) / (b.y - a.y);
  return { y, cx: a.cx + (b.cx - a.cx) * t, cz: a.cz + (b.cz - a.cz) * t, r: a.r.map((v, k) => v + (b.r[k]! - v) * t) };
}

/**
 * The left sleeve (built in the arm's own frame) placed on the left arm, swung with it, and mirrored onto the right
 * arm: one mesh holding both.
 */
function sleevesInBody(
  sleeve: TubeMesh,
  frame: { origin: number[]; x: number[]; y: number[]; z: number[] },
  swing: number,
): TubeMesh {
  const n = sleeve.positions.length / 3;
  const positions = new Float32Array(n * 6);
  const c = Math.cos(swing);
  const s = Math.sin(swing);
  const [ox, oy, oz] = frame.origin as [number, number, number];
  for (let i = 0; i < n; i++) {
    const lx = sleeve.positions[i * 3]!;
    const ly = sleeve.positions[i * 3 + 1]!;
    const lz = sleeve.positions[i * 3 + 2]!;
    const dx = lx * frame.x[0]! + ly * frame.y[0]! + lz * frame.z[0]!;
    const dy = lx * frame.x[1]! + ly * frame.y[1]! + lz * frame.z[1]!;
    const dz = lx * frame.x[2]! + ly * frame.y[2]! + lz * frame.z[2]!;
    const x = ox + dx * c - dy * s;
    const y = oy + dx * s + dy * c;
    const z = oz + dz;
    positions.set([x, y, z], i * 3);
    positions.set([-x, y, z], (n + i) * 3);
  }
  const m = sleeve.indices.length;
  const indices = new Uint32Array(m * 2);
  indices.set(sleeve.indices);
  for (let t = 0; t < m; t += 3) {
    // mirrored: the winding turns over
    indices[m + t] = sleeve.indices[t]! + n;
    indices[m + t + 1] = sleeve.indices[t + 2]! + n;
    indices[m + t + 2] = sleeve.indices[t + 1]! + n;
  }
  return { positions, indices };
}
