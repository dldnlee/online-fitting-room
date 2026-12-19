/**
 * CLOTH THAT HANGS (pure maths; runs in the worker, see morphScene.ts).
 *
 * The garment as garment.ts cuts it is a shell held in shape: it never sags, folds or bunches. Here that shell is
 * treated as cloth and dropped onto the body. It keeps the lengths it was cut with (cloth barely stretches, but
 * gives way easily when pushed together, so it folds instead), resists sharp bends a little, is pulled down by
 * gravity, and rests on the body without passing into it, held by friction where it touches. The neckline and the
 * tops of the sleeves are held where they were cut (the shoulders carry a real garment there).
 *
 * Position-based dynamics: each frame the particles move by their velocity and gravity, then the lengths and the body
 * are enforced a few times over. The settled shape after a fixed number of frames is the result, so the same body
 * and size always drape the same way (and a slider moves the cloth smoothly).
 *
 * Units: cm and seconds, in body coordinates (y up).
 */

export interface ClothPiece {
  positions: Float32Array;
  indices: Uint32Array;
  /** Vertices held where they are. */
  pinned?: ArrayLike<number>;
  /** Vertices of a firm part (a rib cuff): between two of them, the cloth keeps its shape as it was cut. */
  firm?: ArrayLike<number>;
  /**
   * The cloth as it was cut (same layout as `positions`; any position and orientation, even flat as a paper pattern):
   * every edge takes its length from here. Without it, from `positions`. Where the cloth starts wider or longer than
   * it was cut (put on round a body bigger than the garment, or curved in under the bust), it is stretched, and
   * pulls straight until the body stops it. The bends between triangles keep the curve the cloth starts with.
   */
  pattern?: Float32Array;
  /**
   * The cloth when it is longer along y than its pattern (same layout): the links that run along y (within ALONG of
   * it) take their lengths from here instead, so the cloth has more length than room and gathers. Links across, and
   * the triangles' diagonals, keep the pattern's lengths, so it does not widen.
   */
  rest?: Float32Array;
  /** The pattern is the piece laid flat (a paper pattern): straight lines in it are the cloth's own distances. */
  flat?: boolean;
  /**
   * A leash for each vertex: a fixed point (xyz, same layout as `positions`) it may get no farther from than its
   * length. Round a sleeve, the point is the centre of its ring: the sleeve can sag and gather on the arm, but cannot
   * spread wider than it was cut (a limb inside it pushing one side out, gravity pulling the other in). `least`, where
   * given and positive, is how near the point it may get: where a sleeve is stretched round an arm bigger than it, it
   * may not be pulled into the arm.
   */
  leash?: { at: Float32Array; length: Float32Array; least?: Float32Array };
}

export interface BodySurface {
  positions: Float32Array;
  triangles: ArrayLike<number>;
}

export interface DrapeOptions {
  /** Frames simulated. */
  frames?: number;
  /** Constraint passes per frame. */
  iterations?: number;
  /** How far cloth stays off the skin, cm. */
  thickness?: number;
}

const GRAVITY = 981; // cm/s^2
const DT = 1 / 30;
/** Share of the velocity kept from one frame to the next (air drag and the cloth's own damping). */
const DAMPING = 0.9;
/** How much a length is restored per pass when stretched, and when pushed together (cloth buckles easily). */
const STRETCH = 1;
const COMPRESS = 0.3;
/** How strongly a bend between two triangles is straightened per pass. */
const BEND = 0.25;
/** A link runs along y (for a piece's `rest`) when its y component is at least this share of its length. */
const ALONG = 0.95;
/** The farthest a particle moves in a frame, cm (well under REACH, so the skin is always found). */
const MAX_STEP = 0.6;
/** Share of sliding along the skin taken away per frame where cloth touches it. */
const FRICTION = 0.6;
/** Side of a cell of the body's distance grid, cm. */
const CELL = 1;
/** How far from the skin the grid knows where the skin is, cm. */
const REACH = 2.5;
/** How much farther than it was cut a particle may get from the held vertex nearest it (the tethers). */
const TETHER_SLACK = 1.01;

const DEFAULTS: Required<DrapeOptions> = { frames: 30, iterations: 6, thickness: 0.4 };

/** Area-weighted vertex normals of a triangle mesh. */
function normalsOf(p: Float32Array, tris: ArrayLike<number>): Float32Array {
  const n = new Float32Array(p.length);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t]! * 3;
    const b = tris[t + 1]! * 3;
    const c = tris[t + 2]! * 3;
    const ux = p[b]! - p[a]!;
    const uy = p[b + 1]! - p[a + 1]!;
    const uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!;
    const vy = p[c + 1]! - p[a + 1]!;
    const vz = p[c + 2]! - p[a + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) {
      n[i]! += nx;
      n[i + 1]! += ny;
      n[i + 2]! += nz;
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!) || 1;
    n[i]! /= l;
    n[i + 1]! /= l;
    n[i + 2]! /= l;
  }
  return n;
}

/**
 * Where the skin is, near the cloth: a grid over the cloth's box whose every cell holds the body vertex nearest its
 * centre (within REACH). Asking for the skin near a point is then one lookup: the point's side of that vertex's
 * tangent plane, and how far.
 */
export class SkinField {
  private readonly nearest: Int32Array;
  readonly normals: Float32Array;
  private readonly nx: number;
  private readonly ny: number;
  private readonly nz: number;

  constructor(
    private readonly body: BodySurface,
    private readonly lo: [number, number, number],
    hi: [number, number, number],
  ) {
    this.normals = normalsOf(body.positions, body.triangles);
    this.nx = Math.max(1, Math.ceil((hi[0] - lo[0]) / CELL));
    this.ny = Math.max(1, Math.ceil((hi[1] - lo[1]) / CELL));
    this.nz = Math.max(1, Math.ceil((hi[2] - lo[2]) / CELL));
    const cells = this.nx * this.ny * this.nz;
    this.nearest = new Int32Array(cells).fill(-1);
    const best = new Float32Array(cells).fill(Infinity);
    const p = body.positions;
    const r = Math.ceil(REACH / CELL);
    for (let v = 0; v < p.length / 3; v++) {
      const x = p[v * 3]!;
      const y = p[v * 3 + 1]!;
      const z = p[v * 3 + 2]!;
      const ci = Math.floor((x - lo[0]) / CELL);
      const cj = Math.floor((y - lo[1]) / CELL);
      const ck = Math.floor((z - lo[2]) / CELL);
      if (ci < -r || cj < -r || ck < -r || ci >= this.nx + r || cj >= this.ny + r || ck >= this.nz + r) continue;
      for (let i = Math.max(0, ci - r); i <= Math.min(this.nx - 1, ci + r); i++) {
        const dx = lo[0] + (i + 0.5) * CELL - x;
        for (let j = Math.max(0, cj - r); j <= Math.min(this.ny - 1, cj + r); j++) {
          const dy = lo[1] + (j + 0.5) * CELL - y;
          for (let k = Math.max(0, ck - r); k <= Math.min(this.nz - 1, ck + r); k++) {
            const dz = lo[2] + (k + 0.5) * CELL - z;
            const d = dx * dx + dy * dy + dz * dz;
            const c = (i * this.ny + j) * this.nz + k;
            if (d < best[c]!) {
              best[c] = d;
              this.nearest[c] = v;
            }
          }
        }
      }
    }
  }

  /** The body vertex nearest the point, or -1 when the skin is not within reach. */
  vertexNear(x: number, y: number, z: number): number {
    const i = Math.floor((x - this.lo[0]) / CELL);
    const j = Math.floor((y - this.lo[1]) / CELL);
    const k = Math.floor((z - this.lo[2]) / CELL);
    if (i < 0 || j < 0 || k < 0 || i >= this.nx || j >= this.ny || k >= this.nz) return -1;
    return this.nearest[(i * this.ny + j) * this.nz + k]!;
  }

  /** Signed height of the point above the skin (negative: inside), and the skin's normal there; null when far. */
  above(x: number, y: number, z: number): { d: number; n: [number, number, number] } | null {
    const v = this.vertexNear(x, y, z);
    if (v < 0) return null;
    const p = this.body.positions;
    const n: [number, number, number] = [this.normals[v * 3]!, this.normals[v * 3 + 1]!, this.normals[v * 3 + 2]!];
    const d = (x - p[v * 3]!) * n[0] + (y - p[v * 3 + 1]!) * n[1] + (z - p[v * 3 + 2]!) * n[2];
    return { d, n };
  }
}


/**
 * The pieces draped together (they do not touch each other, only the body). Returns each piece's new positions, in
 * the order given. Vertices that coincide (a seam between two pieces' edges) are sewn into one.
 */
export function drape(pieces: readonly ClothPiece[], body: BodySurface, options: DrapeOptions = {}): Float32Array[] {
  const opts = { ...DEFAULTS, ...options };

  // sew: one particle per distinct position
  const key = (x: number, y: number, z: number): string => `${Math.round(x * 200)},${Math.round(y * 200)},${Math.round(z * 200)}`;
  const index = new Map<string, number>();
  const particleOf: Int32Array[] = [];
  const xs: number[] = [];
  for (const piece of pieces) {
    const p = piece.positions;
    const map = new Int32Array(p.length / 3);
    for (let v = 0; v < map.length; v++) {
      const k = key(p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!);
      let i = index.get(k);
      if (i === undefined) {
        i = xs.length / 3;
        index.set(k, i);
        xs.push(p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!);
      }
      map[v] = i;
    }
    particleOf.push(map);
  }
  const n = xs.length / 3;
  const x = Float32Array.from(xs);
  const prev = Float32Array.from(xs);
  const invMass = new Float32Array(n).fill(1);
  pieces.forEach((piece, pi) => {
    for (const v of Array.from(piece.pinned ?? [])) invMass[particleOf[pi]![v]!] = 0;
  });

  const leashAt = new Float32Array(n * 3);
  const leashLength = new Float32Array(n).fill(-1);
  const leashLeast = new Float32Array(n);
  pieces.forEach((piece, pi) => {
    if (!piece.leash) return;
    const m = particleOf[pi]!;
    for (let v = 0; v < m.length; v++) {
      leashAt.set(piece.leash.at.subarray(v * 3, v * 3 + 3), m[v]! * 3);
      leashLength[m[v]!] = piece.leash.length[v]!;
      leashLeast[m[v]!] = piece.leash.least?.[v] ?? 0;
    }
  });

  // links: every edge of every triangle keeps its length; across every pair of triangles sharing an edge, a weak link
  // keeps the fold between them from turning sharp
  const la: number[] = [];
  const lb: number[] = [];
  const lrest: number[] = [];
  const lbend: number[] = [];
  const seen = new Set<number>();
  const opposite = new Map<number, number>();
  const pair = (a: number, b: number): number => (a < b ? a * n + b : b * n + a);
  const len = (a: number, b: number): number => Math.hypot(x[a * 3]! - x[b * 3]!, x[a * 3 + 1]! - x[b * 3 + 1]!, x[a * 3 + 2]! - x[b * 3 + 2]!);
  // a link's length in its own piece's pattern (pieces' patterns may lie anywhere: each is measured on its own)
  const restIn = (piece: ClothPiece, va: number, vb: number): number => {
    const at = (p: Float32Array): [number, number] => {
      const dx = p[va * 3]! - p[vb * 3]!;
      const dy = p[va * 3 + 1]! - p[vb * 3 + 1]!;
      const dz = p[va * 3 + 2]! - p[vb * 3 + 2]!;
      return [Math.hypot(dx, dy, dz), Math.abs(dy)];
    };
    if (piece.rest) {
      const [l, dy] = at(piece.rest);
      if (dy >= l * ALONG) return l;
    }
    return at(piece.pattern ?? piece.positions)[0];
  };
  const firm = new Uint8Array(n);
  pieces.forEach((piece, pi) => {
    for (const v of Array.from(piece.firm ?? [])) firm[particleOf[pi]![v]!] = 1;
  });
  // kind of link: 0 cloth, 1 bend, 2 firm (held either way, fully)
  const link = (a: number, b: number, kind: 0 | 1, rest: number): void => {
    const k = pair(a, b);
    if (a === b || seen.has(k)) return;
    seen.add(k);
    if (rest <= 1e-4) return;
    la.push(a);
    lb.push(b);
    lrest.push(rest);
    lbend.push(firm[a] && firm[b] ? 2 : kind);
  };
  pieces.forEach((piece, pi) => {
    const m = particleOf[pi]!;
    const tri = piece.indices;
    for (let t = 0; t < tri.length; t += 3) {
      const local = [tri[t]!, tri[t + 1]!, tri[t + 2]!];
      const v = local.map((i) => m[i]!);
      for (let e = 0; e < 3; e++) {
        const a = v[e]!;
        const b = v[(e + 1) % 3]!;
        const c = v[(e + 2) % 3]!;
        link(a, b, 0, restIn(piece, local[e]!, local[(e + 1) % 3]!));
        const ek = pair(a, b);
        const other = opposite.get(ek);
        // a bend keeps the curve the cloth starts with (a flat pattern would want to lie flat again)
        if (other === undefined) opposite.set(ek, c);
        else if (other !== c) link(other, c, 1, len(other, c));
      }
    }
  });
  const links = la.length;
  const A = Int32Array.from(la);
  const B = Int32Array.from(lb);
  const REST = Float32Array.from(lrest);
  const BENDS = Uint8Array.from(lbend);

  // tethers: no particle may end up farther from the held vertex nearest it than it was cut. A long chain of lengths
  // solved a few times a frame gives under gravity like elastic; this stops a garment from growing as it hangs
  // (within its own piece: a sleeve tethered to the body's shoulder would be pulled in sideways)
  const tether = new Int32Array(n).fill(-1);
  const reach = new Float32Array(n);
  pieces.forEach((piece, pi) => {
    const m = particleOf[pi]!;
    // in a flat pattern a straight line is the cloth's own shortest way between two points: the tether is exactly
    // as long as the cloth allows. Otherwise the distance the cloth starts at will do, with a little slack
    const flat = piece.flat === true && piece.pattern !== undefined;
    const p = flat ? piece.pattern! : piece.positions;
    const slack = flat ? 1 : TETHER_SLACK;
    const allHeld: number[] = [];
    for (let v = 0; v < m.length; v++) if (invMass[m[v]!] === 0) allHeld.push(v);
    // a few hundred anchors are plenty: a tether to an anchor a little farther off is only a little looser
    const stride = Math.max(1, Math.ceil(allHeld.length / 300));
    const held = allHeld.filter((_, i) => i % stride === 0);
    if (held.length === 0) return;
    for (let v = 0; v < m.length; v++) {
      const i = m[v]!;
      if (invMass[i] === 0 || tether[i]! >= 0) continue;
      let best = Infinity;
      let anchor = -1;
      for (const h of held) {
        const d = Math.hypot(p[v * 3]! - p[h * 3]!, p[v * 3 + 1]! - p[h * 3 + 1]!, p[v * 3 + 2]! - p[h * 3 + 2]!);
        if (d < best) {
          best = d;
          anchor = h;
        }
      }
      // never shorter than the cloth starts (a piece put on stretched is not yanked in by its tethers)
      tether[i] = m[anchor]!;
      reach[i] = Math.max(best * slack, flat ? 0 : best);
    }
  });

  // the skin, over the cloth's box and a margin
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      lo[c] = Math.min(lo[c]!, x[i * 3 + c]!);
      hi[c] = Math.max(hi[c]!, x[i * 3 + c]!);
    }
  }
  const margin = 6;
  const skin = new SkinField(body, [lo[0] - margin, lo[1] - margin * 3, lo[2] - margin], [hi[0] + margin, hi[1] + margin, hi[2] + margin]);

  const bp = body.positions;
  const bn = skin.normals;
  const collide = (friction: boolean): void => {
    const thickness = opts.thickness;
    for (let i = 0; i < n; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      const v = skin.vertexNear(x[o]!, x[o + 1]!, x[o + 2]!);
      if (v < 0) continue;
      const v3 = v * 3;
      const nx = bn[v3]!;
      const ny = bn[v3 + 1]!;
      const nz = bn[v3 + 2]!;
      const d = (x[o]! - bp[v3]!) * nx + (x[o + 1]! - bp[v3 + 1]!) * ny + (x[o + 2]! - bp[v3 + 2]!) * nz;
      if (d >= thickness) continue;
      const push = thickness - d;
      x[o]! += nx * push;
      x[o + 1]! += ny * push;
      x[o + 2]! += nz * push;
      if (!friction) continue;
      // friction: take away part of this frame's slide along the skin
      const dx = x[o]! - prev[o]!;
      const dy = x[o + 1]! - prev[o + 1]!;
      const dz = x[o + 2]! - prev[o + 2]!;
      const dn = dx * nx + dy * ny + dz * nz;
      x[o]! -= (dx - dn * nx) * FRICTION;
      x[o + 1]! -= (dy - dn * ny) * FRICTION;
      x[o + 2]! -= (dz - dn * nz) * FRICTION;
    }
  };

  const fall = GRAVITY * DT * DT;
  const before = new Float32Array(x.length);
  for (let frame = 0; frame < opts.frames; frame++) {
    before.set(x);
    for (let i = 0; i < n; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      let vx = (x[o]! - prev[o]!) * DAMPING;
      let vy = (x[o + 1]! - prev[o + 1]!) * DAMPING - fall;
      let vz = (x[o + 2]! - prev[o + 2]!) * DAMPING;
      // no faster than MAX_STEP a frame: faster, a particle could pass through a limb before the skin is checked
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (speed > MAX_STEP) {
        vx *= MAX_STEP / speed;
        vy *= MAX_STEP / speed;
        vz *= MAX_STEP / speed;
      }
      x[o]! += vx;
      x[o + 1]! += vy;
      x[o + 2]! += vz;
    }
    prev.set(before);
    for (let it = 0; it < opts.iterations; it++) {
      // the body first and the cloth's lengths after: solved the other way round, the body would always have the last
      // word, and cloth pushed out by a limb on one side and pulled by gravity on the other would stretch
      collide(it === 0);
      // alternate the order, so no side of the cloth is always solved last
      const forward = it % 2 === 0;
      for (let q = 0; q < links; q++) {
        const l = forward ? q : links - 1 - q;
        const ia = A[l]!;
        const ib = B[l]!;
        const wa = invMass[ia]!;
        const wb = invMass[ib]!;
        const w = wa + wb;
        if (w === 0) continue;
        const a = ia * 3;
        const b = ib * 3;
        const dx = x[b]! - x[a]!;
        const dy = x[b + 1]! - x[a + 1]!;
        const dz = x[b + 2]! - x[a + 2]!;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 1e-9) continue;
        const diff = d - REST[l]!;
        const kind = BENDS[l]!;
        const k = kind === 2 ? 1 : kind === 1 ? BEND : diff > 0 ? STRETCH : COMPRESS;
        const s = (k * diff) / (d * w);
        x[a]! += dx * s * wa;
        x[a + 1]! += dy * s * wa;
        x[a + 2]! += dz * s * wa;
        x[b]! -= dx * s * wb;
        x[b + 1]! -= dy * s * wb;
        x[b + 2]! -= dz * s * wb;
      }
      for (let i = 0; i < n; i++) {
        const h = tether[i]!;
        if (h < 0) continue;
        const o = i * 3;
        const dx = x[o]! - x[h * 3]!;
        const dy = x[o + 1]! - x[h * 3 + 1]!;
        const dz = x[o + 2]! - x[h * 3 + 2]!;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d <= reach[i]!) continue;
        const f = reach[i]! / d;
        x[o] = x[h * 3]! + dx * f;
        x[o + 1] = x[h * 3 + 1]! + dy * f;
        x[o + 2] = x[h * 3 + 2]! + dz * f;
      }
      // the leashes last: they are the hard limits
      for (let i = 0; i < n; i++) {
        const l = leashLength[i]!;
        if (l < 0 || invMass[i] === 0) continue;
        const o = i * 3;
        const dx = x[o]! - leashAt[o]!;
        const dy = x[o + 1]! - leashAt[o + 1]!;
        const dz = x[o + 2]! - leashAt[o + 2]!;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const least = leashLeast[i]!;
        if (d <= l && d >= least) continue;
        if (d < 1e-6) continue;
        const f = (d > l ? l : least) / d;
        x[o] = leashAt[o]! + dx * f;
        x[o + 1] = leashAt[o + 1]! + dy * f;
        x[o + 2] = leashAt[o + 2]! + dz * f;
      }
    }
  }
  collide(false);

  return pieces.map((piece, pi) => {
    const m = particleOf[pi]!;
    const out = new Float32Array(piece.positions.length);
    for (let v = 0; v < m.length; v++) out.set(x.subarray(m[v]! * 3, m[v]! * 3 + 3), v * 3);
    return out;
  });
}
