/**
 * The blend-shape body's data (tools/blender/make_morph_body.py writes it): one MakeHuman-derived base mesh per sex
 * and the artist-made targets that reshape it, plus what the demo needs to measure it (body parts, landmarks,
 * joints). Pure: no three.js, no fetch (morphBody.ts and mannequin.ts load it).
 *
 * Units: cm. x lateral (+x is the body's left), y up, z to the front. Both sexes share one topology, so a body
 * between the two is a vertex-by-vertex blend of their bases and targets.
 */

export type MorphSex = 'female' | 'male';

/** Body parts, as the file numbers them. */
export const MPART = { torso: 0, head: 1, armL: 2, armR: 3, legL: 4, legR: 5 } as const;

export interface JointAnchor {
  /** Vertices whose centroid, plus `offset`, is the joint. */
  ids: number[];
  offset: [number, number, number];
}

export interface MorphLandmarks {
  crotch: number[];
  bust: number[];
  waist: number[];
  hip: number[];
  thigh: number[];
  knee: number[];
  calf: number[];
  ankle: number[];
  neck: number[];
  neckBase: number[];
  acromionL: number[];
  acromionR: number[];
  shoulder: number[];
  crown: number[];
  sole: number[];
  /** Where along the upper arm (shoulder joint 0, elbow 1) its girth is measured. */
  upperArmAt: [number];
}

export interface MorphData {
  sex: MorphSex | 'unspecified';
  vertexCount: number;
  base: Float32Array;
  /** Polygon sizes (3 or 4) and their vertex indices, in order. */
  faceSizes: Uint8Array;
  faceIndices: Uint32Array;
  part: Uint8Array;
  /** How much of each vertex turns when the arm swings out at the shoulder, 0..1. */
  swing: Float32Array;
  /** Targets as dense deltas (vertexCount * 3), and the vertices each one moves (for a quick full evaluation). */
  targets: Map<string, { ids: Uint32Array; delta: Float32Array }>;
  landmarks: MorphLandmarks;
  anchors: Record<'shoulderL' | 'elbowL' | 'wristL' | 'hipL' | 'kneeL' | 'ankleL', JointAnchor>;
}

interface Header {
  sex: MorphSex;
  vertexCount: number;
  faceCount: number;
  targets: Array<{ name: string; count: number; scale: number }>;
  landmarks: MorphLandmarks;
  anchors: MorphData['anchors'];
  blocks: Record<string, { offset: number; length: number; type: string }>;
}

const MAGIC = 0x4850524d; // "MRPH", little-endian

/** Read a .morph.bin file. Throws on anything that is not one. */
export function parseMorph(buffer: ArrayBuffer): MorphData {
  const view = new DataView(buffer);
  if (buffer.byteLength < 12 || view.getUint32(0, true) !== MAGIC) throw new Error('not a morph body file');
  const version = view.getUint32(4, true);
  if (version !== 1) throw new Error(`morph body file version ${version} is not supported`);
  const headerLength = view.getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 12, headerLength))) as Header;
  const start = 12 + headerLength;
  const block = (name: string): { offset: number; length: number } => {
    const b = header.blocks[name];
    if (!b) throw new Error(`morph body file has no block ${name}`);
    return { offset: start + b.offset, length: b.length };
  };
  const f32 = (name: string): Float32Array => {
    const b = block(name);
    return new Float32Array(buffer.slice(b.offset, b.offset + b.length));
  };
  const u8 = (name: string): Uint8Array => {
    const b = block(name);
    return new Uint8Array(buffer.slice(b.offset, b.offset + b.length));
  };
  const u16 = (name: string): Uint16Array => {
    const b = block(name);
    return new Uint16Array(buffer.slice(b.offset, b.offset + b.length));
  };
  const i16 = (name: string): Int16Array => {
    const b = block(name);
    return new Int16Array(buffer.slice(b.offset, b.offset + b.length));
  };

  const n = header.vertexCount;
  const targets = new Map<string, { ids: Uint32Array; delta: Float32Array }>();
  for (const t of header.targets) {
    const ids = Uint32Array.from(u16(`t:${t.name}:i`));
    const q = i16(`t:${t.name}:d`);
    const delta = new Float32Array(n * 3);
    for (let i = 0; i < ids.length; i++) {
      const v = ids[i]!;
      delta[v * 3] = q[i * 3]! * t.scale;
      delta[v * 3 + 1] = q[i * 3 + 1]! * t.scale;
      delta[v * 3 + 2] = q[i * 3 + 2]! * t.scale;
    }
    targets.set(t.name, { ids, delta });
  }
  const swing8 = u8('swing');
  return {
    sex: header.sex,
    vertexCount: n,
    base: f32('base'),
    faceSizes: u8('faceSizes'),
    faceIndices: Uint32Array.from(u16('faceIndices')),
    part: u8('part'),
    swing: Float32Array.from(swing8, (v) => v / 255),
    targets,
    landmarks: header.landmarks,
    anchors: header.anchors,
  };
}

/**
 * A body between two (t = 0 is a, 1 is b): bases and targets blended vertex by vertex. Topology, parts and
 * landmarks are a's (the files share them). A target only one of the two has counts as zero in the other.
 */
export function blendMorph(a: MorphData, b: MorphData, t: number): MorphData {
  if (a.vertexCount !== b.vertexCount) throw new Error('the two bodies do not share a topology');
  const mix = (x: Float32Array, y: Float32Array): Float32Array => Float32Array.from(x, (v, i) => v + (y[i]! - v) * t);
  const targets = new Map<string, { ids: Uint32Array; delta: Float32Array }>();
  const zero = new Float32Array(a.vertexCount * 3);
  for (const name of new Set([...a.targets.keys(), ...b.targets.keys()])) {
    const ta = a.targets.get(name);
    const tb = b.targets.get(name);
    const delta = mix(ta?.delta ?? zero, tb?.delta ?? zero);
    const ids = new Set<number>([...(ta?.ids ?? []), ...(tb?.ids ?? [])]);
    targets.set(name, { ids: Uint32Array.from([...ids].sort((p, q) => p - q)), delta });
  }
  return { ...a, sex: 'unspecified', base: mix(a.base, b.base), swing: mix(a.swing, b.swing), targets };
}
