/**
 * The mannequin's skin: ONE welded mesh, made in Blender (tools/blender/make_skin.py) and read from a .glb, that follows
 * the ring model the sliders drive.
 *
 * The ring model (bodyModel.ts) is six separate lofts, which is what keeps every slider exact but shows a seam wherever
 * two of them meet. Blender fused them once, at a default body, into a single closed mesh with rounded joints. Each
 * vertex of that mesh remembers where it sits on the ring model: which part, between which two rings, at which angle,
 * and how far in or out of the outline (a few millimetres at most). For any other body the same vertex is put back at
 * the same place on the new rings, so the surface stays one piece, the girths stay what the sliders say, and nothing
 * has to be calibrated: no morph targets, no weights, the rings are the single source of truth.
 *
 * Where two parts move against each other (a thigh grows, an arm swings) the DIFFERENCE between the new and the default
 * pose is smoothed over the few centimetres around each joint, so the joint stays soft whatever the sliders do.
 *
 * Pure maths and a glTF reader; no WebGL. Units: cm; x lateral, y up, z front.
 */
import { armAngleRad, type BodyParams } from './bodyGeometry';
import { buildBodyModel, type BodyModel, type Ring } from './bodyModel';
import { RADIAL } from './ringMath';

export type SkinSex = 'female' | 'male';

/** The bodies the skins were fused at (tools/export-ring-body.ts writes their rings for Blender; keep the two in step). */
export const SKIN_BASE_PARAMS: Record<SkinSex, BodyParams> = {
  female: { sex: 'female', heightCm: 165, chest: 86, waist: 71, hip: 93, thigh: 54, shoulder: 39, sleeve: 53, backLength: 38, legLength: 95 },
  male: { sex: 'male', heightCm: 178, chest: 98, waist: 84, hip: 98, thigh: 57, shoulder: 45, sleeve: 59, backLength: 43, legLength: 102 },
};

/** The parts a vertex can belong to, in the order the file numbers them. */
export const PART = { torso: 0, legL: 1, legR: 2, armL: 3, armR: 4, head: 5 } as const;

export interface Skin {
  count: number;
  /** The vertices as Blender made them, at the base body, cm. */
  rest: Float32Array;
  /** Triangles. */
  indices: Uint32Array;
  /** Which part's rings the vertex follows (see PART). */
  part: Uint8Array;
  /** Ring index and, after the point, how far towards the next ring. */
  yidx: Float32Array;
  /** The angle round the ring, in ring samples: floor is the sample, the rest is the way to the next one. */
  thidx: Float32Array;
  cos: Float32Array;
  sin: Float32Array;
  /** radius = scale * ring radius + offset */
  scale: Float32Array;
  offset: Float32Array;
  /** 0..1: how much the vertex is smoothed (1 on a joint, fading out towards its edge). */
  band: Float32Array;
  /** The vertices with a band, and their neighbours (a flat list of vertex numbers, `neighbourStart` marks each one's). */
  smooth: Uint32Array;
  neighbourStart: Uint32Array;
  neighbours: Uint32Array;
  /** For each smoothed vertex, every vertex within NORMAL_RADIUS of it in the rest pose (the same layout as `neighbours`). */
  nearStart: Uint32Array;
  near: Uint32Array;
  /** The vertices placed on the base body's rings (what `rest` should be, apart from sub-millimetre rounding). */
  base: Float32Array;
}

// --- reading the .glb --------------------------------------------------------------------------------------------

interface GltfJson {
  accessors: Array<{ bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }>;
  bufferViews: Array<{ byteOffset?: number; byteLength: number; byteStride?: number }>;
  meshes: Array<{ primitives: Array<{ attributes: Record<string, number>; indices: number }> }>;
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function readGlb(data: ArrayBuffer): { json: GltfJson; bin: number } {
  const view = new DataView(data);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('not a .glb file');
  let json: GltfJson | undefined;
  let bin = -1;
  for (let offset = 12; offset + 8 <= view.byteLength; ) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, offset + 8, length))) as GltfJson;
    else if (type === 0x004e4942) bin = offset + 8;
    offset += 8 + length;
  }
  if (!json || bin < 0) throw new Error('.glb without a mesh');
  return { json, bin };
}

type Typed = Float32Array | Uint16Array | Uint32Array | Uint8Array;
type TypedConstructor = (new (buffer: ArrayBuffer) => Typed) & (new (length: number) => Typed) & { BYTES_PER_ELEMENT: number };

const TYPES: Record<number, TypedConstructor | undefined> = {
  5126: Float32Array as unknown as TypedConstructor,
  5123: Uint16Array as unknown as TypedConstructor,
  5125: Uint32Array as unknown as TypedConstructor,
  5121: Uint8Array as unknown as TypedConstructor,
};

function readAccessor(data: ArrayBuffer, json: GltfJson, bin: number, index: number): Typed {
  const accessor = json.accessors[index]!;
  const view = json.bufferViews[accessor.bufferView]!;
  const components = COMPONENTS[accessor.type]!;
  const Type = TYPES[accessor.componentType];
  if (!Type) throw new Error(`unsupported component type ${accessor.componentType}`);
  const start = bin + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const size = Type.BYTES_PER_ELEMENT;
  const stride = view.byteStride ?? components * size;
  if (stride === components * size) return new Type(data.slice(start, start + accessor.count * components * size));
  // interleaved: pick the numbers out one by one
  const out = new Type(accessor.count * components);
  const bytes = new DataView(data);
  for (let i = 0; i < accessor.count; i++) {
    for (let c = 0; c < components; c++) {
      const at = start + i * stride + c * size;
      out[i * components + c] =
        size === 4 ? (accessor.componentType === 5126 ? bytes.getFloat32(at, true) : bytes.getUint32(at, true)) : size === 2 ? bytes.getUint16(at, true) : bytes.getUint8(at);
    }
  }
  return out;
}

/** The mesh of a .glb made by make_skin.py: positions in metres plus one float per vertex for each binding number. */
export function parseSkin(data: ArrayBuffer, sex: SkinSex): Skin {
  const { json, bin } = readGlb(data);
  const primitive = json.meshes[0]!.primitives[0]!;
  const floats = (name: string): Float32Array => {
    const index = primitive.attributes[name];
    if (index === undefined) throw new Error(`the skin has no ${name} attribute`);
    return readAccessor(data, json, bin, index) as Float32Array;
  };
  const position = floats('POSITION');
  const count = position.length / 3;
  const rest = new Float32Array(position.length);
  for (let i = 0; i < position.length; i++) rest[i] = position[i]! * 100;
  const indices = Uint32Array.from(readAccessor(data, json, bin, primitive.indices));
  const partFloat = floats('_PART');
  const part = Uint8Array.from(partFloat, (v) => Math.round(v));
  const thidx = floats('_THIDX');
  const cos = new Float32Array(count);
  const sin = new Float32Array(count);
  for (let v = 0; v < count; v++) {
    const angle = (thidx[v]! / RADIAL) * 2 * Math.PI;
    cos[v] = Math.cos(angle);
    sin[v] = Math.sin(angle);
  }
  const band = floats('_BAND');

  // the neighbours of every vertex that is smoothed (a vertex is listed once per triangle edge, which weighs them all alike)
  const smoothList: number[] = [];
  const slot = new Int32Array(count).fill(-1);
  for (let v = 0; v < count; v++) {
    if (band[v]! > 1e-4) {
      slot[v] = smoothList.length;
      smoothList.push(v);
    }
  }
  const degree = new Uint32Array(smoothList.length);
  const edge = (a: number, b: number, visit: (s: number, other: number) => void): void => {
    if (slot[a]! >= 0) visit(slot[a]!, b);
    if (slot[b]! >= 0) visit(slot[b]!, a);
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]!;
    const b = indices[t + 1]!;
    const c = indices[t + 2]!;
    for (const [p, q] of [[a, b], [b, c], [c, a]] as const) edge(p, q, (s) => degree[s]!++);
  }
  const neighbourStart = new Uint32Array(smoothList.length + 1);
  for (let s = 0; s < smoothList.length; s++) neighbourStart[s + 1] = neighbourStart[s]! + degree[s]!;
  const neighbours = new Uint32Array(neighbourStart[smoothList.length]!);
  const fill = neighbourStart.slice(0, smoothList.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]!;
    const b = indices[t + 1]!;
    const c = indices[t + 2]!;
    for (const [p, q] of [[a, b], [b, c], [c, a]] as const) edge(p, q, (s, other) => (neighbours[fill[s]!++] = other));
  }

  // the vertices close to each smoothed one in space, whatever the triangles say: the rows of a seam can be a few
  // tenths of a millimetre apart, so triangle neighbours alone never reach the rows on either side
  const cell = (c: number): number => Math.floor(c / NORMAL_RADIUS);
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  for (let v = 0; v < count; v++) {
    const k = key(cell(rest[v * 3]!), cell(rest[v * 3 + 1]!), cell(rest[v * 3 + 2]!));
    const list = grid.get(k);
    if (list) list.push(v);
    else grid.set(k, [v]);
  }
  const nearStart = new Uint32Array(smoothList.length + 1);
  const nearList: number[] = [];
  for (let s = 0; s < smoothList.length; s++) {
    const v = smoothList[s]!;
    const [x, y, z] = [rest[v * 3]!, rest[v * 3 + 1]!, rest[v * 3 + 2]!];
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (let k = -1; k <= 1; k++) {
          const list = grid.get(key(cell(x) + i, cell(y) + j, cell(z) + k));
          if (!list) continue;
          for (const u of list) {
            const d = Math.hypot(rest[u * 3]! - x, rest[u * 3 + 1]! - y, rest[u * 3 + 2]! - z);
            if (d <= NORMAL_RADIUS) nearList.push(u);
          }
        }
      }
    }
    nearStart[s + 1] = nearList.length;
  }

  const skin: Skin = {
    count,
    rest,
    indices,
    part,
    yidx: floats('_YIDX'),
    thidx,
    cos,
    sin,
    scale: floats('_SCALE'),
    offset: floats('_OFFSET'),
    band,
    smooth: Uint32Array.from(smoothList),
    neighbourStart,
    neighbours,
    nearStart,
    near: Uint32Array.from(nearList),
    base: new Float32Array(count * 3),
  };
  const params = SKIN_BASE_PARAMS[sex];
  poseSkin(skin, buildBodyModel(params), armAngleRad(params), skin.base);
  return skin;
}

// --- putting the vertices on a ring model --------------------------------------------------------------------------

interface RingPack {
  n: number;
  ys: Float64Array;
  cx: Float64Array;
  cz: Float64Array;
  r: Float64Array;
}

function pack(rings: readonly Ring[]): RingPack {
  const n = rings.length;
  const out: RingPack = { n, ys: new Float64Array(n), cx: new Float64Array(n), cz: new Float64Array(n), r: new Float64Array(n * RADIAL) };
  rings.forEach((ring, i) => {
    out.ys[i] = ring.y;
    out.cx[i] = ring.cx;
    out.cz[i] = ring.cz;
    out.r.set(ring.r, i * RADIAL);
  });
  return out;
}

/**
 * Every vertex put at its place on the rings of `model` (arms swung out by `armAngle`, as the mannequin hangs them).
 * `heights` gets each vertex's height in its own part's frame: the zone colours read it (arms: below the shoulder pivot).
 */
export function poseSkin(skin: Skin, model: BodyModel, armAngle: number, positions: Float32Array, heights?: Float32Array): void {
  const packs = [model.torso, model.legL, model.legR, model.armL, model.armR, model.head.rings].map(pack);
  const sin = Math.sin(armAngle);
  const cos = Math.cos(armAngle);
  const { part, yidx, thidx, scale, offset } = skin;
  for (let v = 0; v < skin.count; v++) {
    const p = part[v]!;
    const rings = packs[p]!;
    const yi = yidx[v]!;
    const i = Math.min(Math.max(Math.floor(yi), 0), rings.n - 2);
    const f = yi - i;
    const y = rings.ys[i]! + (rings.ys[i + 1]! - rings.ys[i]!) * f;
    const cx = rings.cx[i]! + (rings.cx[i + 1]! - rings.cx[i]!) * f;
    const cz = rings.cz[i]! + (rings.cz[i + 1]! - rings.cz[i]!) * f;
    const k = Math.floor(thidx[v]!);
    const g = thidx[v]! - k;
    const k0 = k % RADIAL;
    const k1 = (k0 + 1) % RADIAL;
    const a = i * RADIAL;
    const b = a + RADIAL;
    const lo = rings.r[a + k0]! + (rings.r[b + k0]! - rings.r[a + k0]!) * f;
    const hi = rings.r[a + k1]! + (rings.r[b + k1]! - rings.r[a + k1]!) * f;
    const rho = scale[v]! * (lo + (hi - lo) * g) + offset[v]!;
    let x = cx + rho * skin.cos[v]!;
    let z = cz + rho * skin.sin[v]!;
    let wy = y;
    if (p === PART.armL || p === PART.armR) {
      // the arm hangs from the shoulder pivot, swung out by the arm angle (the right one mirrored)
      const side = p === PART.armL ? 1 : -1;
      const s = side * sin;
      const rx = x * cos - y * s;
      const ry = x * s + y * cos;
      x = side * model.pivot.x + rx;
      wy = model.pivot.y + ry;
      z += model.pivot.z;
    }
    positions[v * 3] = x;
    positions[v * 3 + 1] = wy;
    positions[v * 3 + 2] = z;
    if (heights) heights[v] = y;
  }
}

/** Soften the move from the base body round every joint: the vertices there take the average move of their neighbours. */
const SMOOTH_PASSES = 14;
const SMOOTH_STEP = 0.5;

/**
 * The skin for a body: the vertices as Blender made them, moved by how far the rings have moved from the base body's,
 * with that move smoothed round the joints. `heights` is as in poseSkin.
 */
export function fitSkin(skin: Skin, model: BodyModel, armAngle: number, heights?: Float32Array): Float32Array {
  const move = new Float32Array(skin.count * 3);
  poseSkin(skin, model, armAngle, move, heights);
  for (let i = 0; i < move.length; i++) move[i] = move[i]! - skin.base[i]!;
  // each vertex takes the move of the vertices near it in space, not only of its triangle neighbours: at a joint the rows
  // of vertices on either side are a few millimetres apart and joined by long thin triangles, whose edges mostly run
  // along the row, so a move that differs between the two sides would hardly be shared across it
  const { smooth, nearStart, near, band } = skin;
  const next = new Float32Array(smooth.length * 3);
  for (let pass = 0; pass < SMOOTH_PASSES; pass++) {
    for (let s = 0; s < smooth.length; s++) {
      const v = smooth[s]!;
      const from = nearStart[s]!;
      const to = nearStart[s + 1]!;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let e = from; e < to; e++) {
        const u = near[e]! * 3;
        sx += move[u]!;
        sy += move[u + 1]!;
        sz += move[u + 2]!;
      }
      const d = Math.max(1, to - from);
      const w = SMOOTH_STEP * band[v]!;
      next[s * 3] = move[v * 3]! + w * (sx / d - move[v * 3]!);
      next[s * 3 + 1] = move[v * 3 + 1]! + w * (sy / d - move[v * 3 + 1]!);
      next[s * 3 + 2] = move[v * 3 + 2]! + w * (sz / d - move[v * 3 + 2]!);
    }
    for (let s = 0; s < smooth.length; s++) {
      const v = smooth[s]! * 3;
      move[v] = next[s * 3]!;
      move[v + 1] = next[s * 3 + 1]!;
      move[v + 2] = next[s * 3 + 2]!;
    }
  }
  for (let i = 0; i < move.length; i++) move[i] = skin.rest[i]! + move[i]!;
  return move;
}

/** How far round a joint vertex the normals are averaged (smoothNormals), cm. */
const NORMAL_RADIUS = 0.9;
/** Passes of normal smoothing round the joints (see smoothNormals). */
const NORMAL_PASSES = 3;
/** Normals more than this far apart (their dot product) belong to different surfaces (a crease, the gap between the thighs). */
const NORMAL_AGREEMENT = 0.6;

/**
 * Soften the shading across the joints. The welded surface has a row of vertices where two parts meet, a few tenths of a
 * millimetre from the rows beside it, and the normals there (an average over faces of two different grids) can tilt enough
 * from the rows beside them to show as a thin light line. A vertex on a joint takes the average normal of the vertices near
 * it in space (those on the same side of any crease), by its band, a few times over. `normals` is the geometry's normal
 * array (unit vectors, three per vertex); it is changed in place.
 */
export function smoothNormals(skin: Skin, normals: Float32Array): void {
  const { smooth, nearStart, near, band } = skin;
  const next = new Float32Array(smooth.length * 3);
  for (let pass = 0; pass < NORMAL_PASSES; pass++) {
    for (let s = 0; s < smooth.length; s++) {
      const v = smooth[s]! * 3;
      const [nx, ny, nz] = [normals[v]!, normals[v + 1]!, normals[v + 2]!];
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let used = 0;
      for (let e = nearStart[s]!; e < nearStart[s + 1]!; e++) {
        const u = near[e]! * 3;
        const [ux, uy, uz] = [normals[u]!, normals[u + 1]!, normals[u + 2]!];
        if (ux * nx + uy * ny + uz * nz < NORMAL_AGREEMENT) continue;
        sx += ux;
        sy += uy;
        sz += uz;
        used++;
      }
      const w = Math.min(1, 1.2 * band[smooth[s]!]!);
      const x = nx + w * (used ? sx / used - nx : 0);
      const y = ny + w * (used ? sy / used - ny : 0);
      const z = nz + w * (used ? sz / used - nz : 0);
      const length = Math.hypot(x, y, z) || 1;
      next[s * 3] = x / length;
      next[s * 3 + 1] = y / length;
      next[s * 3 + 2] = z / length;
    }
    for (let s = 0; s < smooth.length; s++) {
      const v = smooth[s]! * 3;
      normals[v] = next[s * 3]!;
      normals[v + 1] = next[s * 3 + 1]!;
      normals[v + 2] = next[s * 3 + 2]!;
    }
  }
}

// --- the skins in use --------------------------------------------------------------------------------------------

const skins: Partial<Record<SkinSex, Skin>> = {};

export function registerSkin(sex: SkinSex, skin: Skin | undefined): void {
  if (skin) skins[sex] = skin;
  else delete skins[sex];
}

/** The skin a body takes: the female one for a body in between (its rings are the female template's blended with the male's). */
export function skinFor(sex: BodyParams['sex']): Skin | undefined {
  return skins[sex === 'male' ? 'male' : 'female'];
}
