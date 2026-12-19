/**
 * EVERYTHING A SLIDER CHANGE COSTS, IN ONE PLACE (pure maths; runs in a worker, see morphWorker.ts).
 *
 * Body parameters (and the garment's size, if one is worn) in; out, the posed body's vertices and the garment's
 * meshes, ready to draw: the solve (morphBody.ts), the stance (feet on the floor, arms swung clear of the hips or the
 * garment), the ring model cut from the surface, and the garment cut to it (garment.ts). The main thread then only
 * eases what it shows towards this and draws it (mannequin.ts).
 */
import { H, type BodyParams } from './bodyGeometry';
import { drape } from './drape';
import { SHELL_HALF_SEGMENTS, SLEEVE_RADIAL, buildShellEdges, buildShellHalf, buildSleeve, topFrame, type GarmentSpec, type ShellMesh, type SleeveMesh, type TubeMesh } from './garment';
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
/** How much farther out from the forearm a long sleeve's underside lies than the forearm's own skin, cm. */
const SLEEVE_ALLOWANCE = 2;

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

  /**
   * `hangs`: drape the garment as cloth (drape.ts). Without, it is answered as cut (a shell held in shape): several
   * times faster, for while a slider is still moving.
   */
  dress(p: BodyParams, spec: GarmentSpec | null, hangs = true): DressedBody {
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
    // a long sleeve lies round the forearm: the arm hangs that much farther out, or the cloth is pinched at the hip
    const clearance = GARMENT_CLEARANCE + (spec?.sleeveLength !== undefined ? SLEEVE_ALLOWANCE : 0);
    const clearOf = (y: number): Ring | null => {
      const ring = outline(y);
      if (!ring) return null;
      let r = ring.r.map((v) => v + BODY_CLEARANCE);
      if (frame && y >= frame.hemY && y <= frame.neckY) {
        const shell = ringsAt(frame.rings, y);
        // the shell's rings share the body outline's centre and angles (garment.ts's topFrame)
        if (shell) r = r.map((v, k) => Math.max(v, shell.r[k]! + clearance));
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
      // the garment as cut, from the chart alone: the cloth's lengths come from it, so a size is the same cloth on
      // every body (only stretched where the body is bigger than it)
      const ownFrame = { ...posedFrame, rings: posedFrame.rings.map((r) => ({ ...r, r: r.cut })) };
      const cut = {
        frontPattern: flatPanel(buildShellHalf(ownFrame, 'front').positions),
        backPattern: flatPanel(buildShellHalf(ownFrame, 'back').positions),
        front: buildShellHalf(posedFrame, 'front'),
        frontEdges: buildShellEdges(posedFrame, 'front'),
        back: buildShellHalf(posedFrame, 'back'),
        backEdges: buildShellEdges(posedFrame, 'back'),
        sleeve: buildSleeve(p, spec, posedModel),
      };
      const texture = { texWidthCm: posedFrame.texWidthCm, lengthCm: posedFrame.lengthCm, hemFlatWidthCm: posedFrame.hemFlatWidthCm };
      garment = hangs
        ? { texture, ...hang(cut, posedModel.armFrame, { positions: posedFine, triangles: body.sub.triangles }, posedModel.level!(H.shoulder)) }
        : {
            texture,
            front: cut.front,
            frontEdges: cut.frontEdges,
            back: cut.back,
            backEdges: cut.backEdges,
            sleeves: sleevesInBody(cut.sleeve, posedModel.armFrame, 0),
          };
    }

    return { sex, coarse, levels, joints: posedJoints, swing, measured: solution.measured, error: solution.error, garment };
  }
}

/**
 * The garment as cut, dropped onto the body as cloth (drape.ts). The panels hang from the neckline, the sleeve from
 * the top of the arm; the hem's and the neckline's bands move with the panel's edge they turn in from. The left
 * sleeve is draped and mirrored onto the right arm, so the two always match.
 */
function hang(
  cut: {
    front: ShellMesh;
    frontEdges: ShellMesh;
    back: ShellMesh;
    backEdges: ShellMesh;
    sleeve: SleeveMesh;
    frontPattern: Float32Array;
    backPattern: Float32Array;
  },
  armFrame: { origin: number[]; x: number[]; y: number[]; z: number[] },
  body: { positions: Float32Array; triangles: ArrayLike<number> },
  shoulderY: number,
): Omit<DressedGarment, 'texture'> {
  const per = SHELL_HALF_SEGMENTS + 1;
  const rows = cut.front.positions.length / 3 / per;
  // the panels hang from the shoulders: every row from the shoulder line up is held as cut
  const shoulders: number[] = [];
  for (let v = 0; v < rows * per; v++) if (cut.front.positions[v * 3 + 1]! >= shoulderY - TORSO_HELD) shoulders.push(v);

  const both = sleevesInBody(cut.sleeve, armFrame, 0);
  const n = cut.sleeve.positions.length / 3;
  const left: TubeMesh = { positions: both.positions.slice(0, n * 3), indices: cut.sleeve.indices };
  // the sleeve hangs from its cap: the top ring and the dome over the shoulder
  let topY = -Infinity;
  for (let i = 1; i < cut.sleeve.positions.length; i += 3) topY = Math.max(topY, cut.sleeve.positions[i]!);
  const cap: number[] = [];
  for (let i = 0; i < n; i++) if (cut.sleeve.positions[i * 3 + 1]! >= topY - SLEEVE_HELD) cap.push(i);
  // the cuff is rib: firm, it keeps its round shape where the rest of the sleeve flattens as it hangs
  const cuff: number[] = [];
  for (let i = 0; i < n; i++) if (cut.sleeve.positions[i * 3 + 1]! <= cut.sleeve.cuffY + CUFF_BAND) cuff.push(i);

  const [front, back, sleeve] = drape(
    [
      { positions: cut.front.positions, indices: cut.front.indices, pinned: shoulders, pattern: cut.frontPattern, flat: true },
      { positions: cut.back.positions, indices: cut.back.indices, pinned: shoulders, pattern: cut.backPattern, flat: true },
      {
        positions: left.positions,
        indices: left.indices,
        pinned: cap,
        firm: cuff,
        pattern: cut.sleeve.pattern,
        rest: gathered(cut.sleeve),
        leash: leashes(left.positions, cut.sleeve, armFrame),
      },
    ],
    body,
  ) as [Float32Array, Float32Array, Float32Array];

  // the bands: rows 0 and 1 turn in from the hem (the panel's first row), rows 2 and 3 from the neckline (its last)
  const band = (edges: ShellMesh, panelBefore: Float32Array, panelAfter: Float32Array): ShellMesh => {
    const positions = Float32Array.from(edges.positions);
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < per; k++) {
        const from = (row < 2 ? k : (rows - 1) * per + k) * 3;
        const to = (row * per + k) * 3;
        for (let c = 0; c < 3; c++) positions[to + c]! += panelAfter[from + c]! - panelBefore[from + c]!;
      }
    }
    return { ...edges, positions };
  };

  const sleeves = { ...both, positions: Float32Array.from(both.positions) };
  for (let i = 0; i < n; i++) {
    sleeves.positions.set(sleeve.subarray(i * 3, i * 3 + 3), i * 3);
    sleeves.positions.set([-sleeve[i * 3]!, sleeve[i * 3 + 1]!, sleeve[i * 3 + 2]!], (n + i) * 3);
  }
  return {
    front: { ...cut.front, positions: front },
    frontEdges: band(cut.frontEdges, cut.front.positions, front),
    back: { ...cut.back, positions: back },
    backEdges: band(cut.backEdges, cut.back.positions, back),
    sleeves,
  };
}

/**
 * A panel of the shell laid flat, as its paper pattern: each row keeps its length across (the garment's girth there,
 * measured along the row from the panel's centre) and lies at its own height. Cloth cut from this hangs straight down
 * from what it rests on (the bust, the shoulder blades) instead of curving back in under it, as a body-shaped shell
 * would: a flat piece of cloth cannot take a body's double curves without folds.
 */
function flatPanel(panel: Float32Array): Float32Array {
  const per = SHELL_HALF_SEGMENTS + 1;
  const rows = panel.length / 3 / per;
  const flat = new Float32Array(panel.length);
  const mid = SHELL_HALF_SEGMENTS / 2;
  for (let r = 0; r < rows; r++) {
    const at = (k: number): number => (r * per + k) * 3;
    const s = new Float64Array(per);
    for (let k = mid + 1; k < per; k++) {
      s[k] = s[k - 1]! + Math.hypot(panel[at(k)]! - panel[at(k - 1)]!, panel[at(k) + 2]! - panel[at(k - 1) + 2]!);
    }
    for (let k = mid - 1; k >= 0; k--) {
      s[k] = s[k + 1]! - Math.hypot(panel[at(k)]! - panel[at(k + 1)]!, panel[at(k) + 2]! - panel[at(k + 1) + 2]!);
    }
    for (let k = 0; k < per; k++) flat.set([s[k]!, panel[at(k) + 1]!, 0], at(k));
  }
  return flat;
}

/** How far down from its top the sleeve is held where it was cut (its cap over the shoulder), cm. */
const SLEEVE_HELD = 3.5;
/**
 * The sleeve's own shape, in the arm's frame: its pattern, but with its `extra` length added to the stretch above the
 * cuff (GATHER_SPAN long), where a long sleeve gathers. Lengths do not change with the frame, so the arm's will do.
 */
function gathered(sleeve: SleeveMesh): Float32Array {
  const rest = Float32Array.from(sleeve.pattern);
  if (sleeve.extra <= 0) return rest;
  const a = sleeve.cuffY + CUFF_BAND;
  const b = a + GATHER_SPAN;
  const scale = (GATHER_SPAN + sleeve.extra) / GATHER_SPAN;
  for (let i = 1; i < rest.length; i += 3) {
    const y = rest[i]!;
    if (y >= b) continue;
    rest[i] = y >= a ? b - (b - y) * scale : b - GATHER_SPAN * scale - (a - y);
  }
  return rest;
}

/**
 * Each sleeve vertex's leash (drape.ts): to the centre of the arm's section at its ring, a little longer than the ring's radius there (more
 * where the sleeve gathers above the cuff, which needs room to fold), and no shorter than the arm reaches from there. `placed` is the sleeve in body coordinates.
 */
function leashes(
  placed: Float32Array,
  sleeve: SleeveMesh,
  frame: { origin: number[]; x: number[]; y: number[]; z: number[] },
): { at: Float32Array; length: Float32Array; least: Float32Array } {
  const per = SLEEVE_RADIAL + 1;
  const count = placed.length / 3;
  const rings = Math.floor((count - 1) / per);
  const at = new Float32Array(placed.length);
  const length = new Float32Array(count).fill(1e6);
  const least = new Float32Array(count);
  const gatherTop = sleeve.cuffY + CUFF_BAND + GATHER_SPAN;
  for (let r = 0; r < rings; r++) {
    // the centre of the arm's section, in body coordinates
    const [lx, ly, lz] = [0, 1, 2].map((j) => sleeve.armCentres[r * 3 + j]!) as [number, number, number];
    const c = [0, 1, 2].map((j) => frame.origin[j]! + lx * frame.x[j]! + ly * frame.y[j]! + lz * frame.z[j]!);
    const localY = sleeve.positions[r * per * 3 + 1]!;
    const slack = sleeve.extra > 0 && localY < gatherTop ? LEASH_GATHER : LEASH_SLACK;
    // never nearer the arm's centre than the arm reaches (the skin alone does not stop cloth pulled tight round the
    // elbow)
    const clear = sleeve.armClearance[r] ?? 0;
    for (let k = 0; k < per; k++) {
      const v = r * per + k;
      at.set(c, v * 3);
      const d = Math.hypot(placed[v * 3]! - c[0]!, placed[v * 3 + 1]! - c[1]!, placed[v * 3 + 2]! - c[2]!);
      length[v] = d * slack;
      least[v] = Math.min(d, clear);
    }
  }
  return { at, length, least };
}

/** How much farther than it was cut a sleeve may lie from its ring's centre; where it gathers above the cuff. */
const LEASH_SLACK = 1.08;
const LEASH_GATHER = 1.3;

/** Length of forearm above the cuff over which a long sleeve's extra length gathers, cm. */
const GATHER_SPAN = 18;
/** Height of a long sleeve's rib cuff, cm. */
const CUFF_BAND = 4;
/** How far below the shoulder line the panels are held where they were cut, cm. */
const TORSO_HELD = 0;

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
  let uvs: Float32Array | undefined;
  if (sleeve.uvs) {
    // the left sleeve takes the texture's left half, the right sleeve its right half (flatLay.ts's bakeSleeves)
    uvs = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      uvs[i * 2] = sleeve.uvs[i * 2]! * 0.5;
      uvs[i * 2 + 1] = sleeve.uvs[i * 2 + 1]!;
      uvs[(n + i) * 2] = 0.5 + sleeve.uvs[i * 2]! * 0.5;
      uvs[(n + i) * 2 + 1] = sleeve.uvs[i * 2 + 1]!;
    }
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
  return uvs ? { positions, indices, uvs } : { positions, indices };
}
