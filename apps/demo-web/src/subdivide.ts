/**
 * One level of Catmull-Clark subdivision, as a fixed linear stencil: every fine vertex is a weighted sum of coarse
 * vertices, so subdividing a posed or morphed body is one sparse multiply (the topology never changes). Handles
 * quads and triangles, and open edges (crease rules) should a mesh have any.
 *
 * Fine vertices are numbered: the coarse vertices' new positions first (same index), then one per edge, then one
 * per face. Pure: no three.js.
 */

export interface Subdivision {
  coarseCount: number;
  fineCount: number;
  /** CSR stencil: fine vertex f = sum over k in [offsets[f], offsets[f+1]) of weights[k] * coarse[indices[k]]. */
  offsets: Uint32Array;
  indices: Uint32Array;
  weights: Float32Array;
  /** Fine triangles (each fine quad split in two). */
  triangles: Uint32Array;
  /** For each fine vertex, the coarse vertex it is closest to in the topology (for per-vertex labels). */
  nearest: Uint32Array;
}

export function buildSubdivision(coarseCount: number, faceSizes: ArrayLike<number>, faceIndices: ArrayLike<number>): Subdivision {
  const faceCount = faceSizes.length;
  const faceStart = new Uint32Array(faceCount + 1);
  for (let f = 0; f < faceCount; f++) faceStart[f + 1] = faceStart[f]! + faceSizes[f]!;

  // edges: id per unordered pair, with the faces on each side
  const edgeId = new Map<number, number>();
  const edgeA: number[] = [];
  const edgeB: number[] = [];
  const edgeFaces: number[][] = [];
  const key = (a: number, b: number): number => (a < b ? a * coarseCount + b : b * coarseCount + a);
  const faceEdges: number[][] = [];
  for (let f = 0; f < faceCount; f++) {
    const s = faceStart[f]!;
    const n = faceSizes[f]!;
    const list: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = faceIndices[s + i]!;
      const b = faceIndices[s + ((i + 1) % n)]!;
      const k = key(a, b);
      let e = edgeId.get(k);
      if (e === undefined) {
        e = edgeA.length;
        edgeId.set(k, e);
        edgeA.push(a);
        edgeB.push(b);
        edgeFaces.push([]);
      }
      edgeFaces[e]!.push(f);
      list.push(e);
    }
    faceEdges.push(list);
  }
  const edgeCount = edgeA.length;

  // per vertex: incident edges and faces
  const vertEdges: number[][] = Array.from({ length: coarseCount }, () => []);
  const vertFaces: number[][] = Array.from({ length: coarseCount }, () => []);
  for (let e = 0; e < edgeCount; e++) {
    vertEdges[edgeA[e]!]!.push(e);
    vertEdges[edgeB[e]!]!.push(e);
  }
  for (let f = 0; f < faceCount; f++) {
    for (let i = faceStart[f]!; i < faceStart[f + 1]!; i++) vertFaces[faceIndices[i]!]!.push(f);
  }

  type Row = Map<number, number>;
  const add = (row: Row, v: number, w: number): void => {
    row.set(v, (row.get(v) ?? 0) + w);
  };
  const facePoint = (f: number, row: Row, w: number): void => {
    const s = faceStart[f]!;
    const n = faceSizes[f]!;
    for (let i = 0; i < n; i++) add(row, faceIndices[s + i]!, w / n);
  };

  const rows: Row[] = [];
  const nearest = new Uint32Array(coarseCount + edgeCount + faceCount);
  // vertex points
  for (let v = 0; v < coarseCount; v++) {
    const row: Row = new Map();
    const edges = vertEdges[v]!;
    const boundary = edges.filter((e) => edgeFaces[e]!.length < 2);
    if (edges.length === 0) {
      add(row, v, 1);
    } else if (boundary.length >= 2) {
      // crease: (v6 + the two boundary neighbours) / 8
      add(row, v, 0.75);
      for (const e of boundary.slice(0, 2)) add(row, edgeA[e] === v ? edgeB[e]! : edgeA[e]!, 0.125);
    } else {
      const n = edges.length;
      const faces = vertFaces[v]!;
      // Q / n: the average of the face points
      for (const f of faces) facePoint(f, row, 1 / (faces.length * n));
      // 2R / n: R the average of the edge midpoints
      for (const e of edges) {
        add(row, edgeA[e]!, 1 / (n * n));
        add(row, edgeB[e]!, 1 / (n * n));
      }
      add(row, v, (n - 3) / n);
    }
    rows.push(row);
    nearest[v] = v;
  }
  // edge points
  for (let e = 0; e < edgeCount; e++) {
    const row: Row = new Map();
    const faces = edgeFaces[e]!;
    if (faces.length === 2) {
      add(row, edgeA[e]!, 0.25);
      add(row, edgeB[e]!, 0.25);
      facePoint(faces[0]!, row, 0.25);
      facePoint(faces[1]!, row, 0.25);
    } else {
      add(row, edgeA[e]!, 0.5);
      add(row, edgeB[e]!, 0.5);
    }
    rows.push(row);
    nearest[coarseCount + e] = edgeA[e]!;
  }
  // face points
  for (let f = 0; f < faceCount; f++) {
    const row: Row = new Map();
    facePoint(f, row, 1);
    rows.push(row);
    nearest[coarseCount + edgeCount + f] = faceIndices[faceStart[f]!]!;
  }

  const fineCount = rows.length;
  const offsets = new Uint32Array(fineCount + 1);
  for (let i = 0; i < fineCount; i++) offsets[i + 1] = offsets[i]! + rows[i]!.size;
  const indices = new Uint32Array(offsets[fineCount]!);
  const weights = new Float32Array(offsets[fineCount]!);
  rows.forEach((row, i) => {
    let k = offsets[i]!;
    for (const [v, w] of row) {
      indices[k] = v;
      weights[k] = w;
      k++;
    }
  });

  // fine faces: each coarse n-gon becomes n quads (corner, edge point, face point, previous edge point)
  const tris: number[] = [];
  for (let f = 0; f < faceCount; f++) {
    const s = faceStart[f]!;
    const n = faceSizes[f]!;
    const fp = coarseCount + edgeCount + f;
    const edges = faceEdges[f]!;
    for (let i = 0; i < n; i++) {
      const corner = faceIndices[s + i]!;
      const next = coarseCount + edges[i]!;
      const prev = coarseCount + edges[(i + n - 1) % n]!;
      tris.push(corner, next, fp, corner, fp, prev);
    }
  }
  return { coarseCount, fineCount, offsets, indices, weights, triangles: Uint32Array.from(tris), nearest };
}

/** Apply the stencil to xyz positions (coarse in, fine out). */
export function subdividePositions<T extends Float32Array = Float32Array<ArrayBuffer>>(s: Subdivision, coarse: ArrayLike<number>, out: T = new Float32Array(s.fineCount * 3) as T): T {
  const { offsets, indices, weights } = s;
  for (let f = 0; f < s.fineCount; f++) {
    let x = 0;
    let y = 0;
    let z = 0;
    for (let k = offsets[f]!; k < offsets[f + 1]!; k++) {
      const v = indices[k]! * 3;
      const w = weights[k]!;
      x += w * coarse[v]!;
      y += w * coarse[v + 1]!;
      z += w * coarse[v + 2]!;
    }
    out[f * 3] = x;
    out[f * 3 + 1] = y;
    out[f * 3 + 2] = z;
  }
  return out;
}

/** Apply the stencil to one value per vertex. */
export function subdivideScalars(s: Subdivision, coarse: ArrayLike<number>): Float32Array {
  const out = new Float32Array(s.fineCount);
  for (let f = 0; f < s.fineCount; f++) {
    let acc = 0;
    for (let k = s.offsets[f]!; k < s.offsets[f + 1]!; k++) acc += s.weights[k]! * coarse[s.indices[k]!]!;
    out[f] = acc;
  }
  return out;
}
