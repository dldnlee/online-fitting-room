/**
 * The blend-shape mannequin on screen: one smooth, subdivided surface (and the garment cut to it) that eases towards
 * every new body the worker solves, the way a game's character creator does: a slider drag never snaps the body, it
 * flows, with the same spring on the body and on the cloth so the two stay together.
 *
 * The heavy work (solving, posing, cutting the garment) is in a worker (morphWorker.ts); this file only moves vertices
 * and draws them.
 */
import * as THREE from 'three';
import { NEUTRAL, ZONE_BANDS, zoneColorAt, type Band, type BodyParams } from './bodyGeometry';
import type { GarmentSpec, ShellMesh, TubeMesh } from './garment';
import { fractionMap } from './meshModel';
import { MPART } from './morphData';
import type { DressedBody, DressedGarment, SceneTopology } from './morphScene';
import type { WorkerReply, WorkerRequest } from './morphWorker';
import { subdividePositions, type Subdivision } from './subdivide';

export type ZoneVerdicts = Partial<Record<string, 'tight' | 'fit' | 'loose'>>;

/**
 * The spring's angular frequency, 1/s. Critically damped: no overshoot, and a slider jump settles to within a
 * millimetre in about half a second, a drag follows a beat behind the hand.
 */
const OMEGA = 13;

/** Positions that ease towards a target with a critically damped spring (exact for any frame time). */
class Spring {
  readonly shown: Float32Array;
  private readonly velocity: Float32Array;
  target: Float32Array;

  constructor(initial: Float32Array) {
    this.shown = Float32Array.from(initial);
    this.velocity = new Float32Array(initial.length);
    this.target = Float32Array.from(initial);
  }

  /** Advance by dt seconds. Returns whether it is still moving. */
  step(dt: number): boolean {
    const { shown, velocity, target } = this;
    const e = Math.exp(-OMEGA * dt);
    let moving = false;
    for (let i = 0; i < shown.length; i++) {
      const y = shown[i]! - target[i]!;
      const temp = (velocity[i]! + OMEGA * y) * dt;
      velocity[i] = (velocity[i]! - OMEGA * temp) * e;
      const next = target[i]! + (y + temp) * e;
      shown[i] = next;
      if (Math.abs(next - target[i]!) > 0.002 || Math.abs(velocity[i]!) > 0.01) moving = true;
    }
    if (!moving) {
      shown.set(target);
      velocity.fill(0);
    }
    return moving;
  }
}

interface Piece {
  mesh: THREE.Mesh;
  spring: Spring;
}

type PieceName = 'front' | 'frontEdges' | 'back' | 'backEdges' | 'sleeves';

export interface MorphFigureOptions {
  /** The body material (vertex colours carry the fit zones). */
  bodyMaterial: THREE.Material;
  /** Materials for the garment: the panels get their photo, the sleeves a plain colour. */
  garmentMaterials: (texture: DressedGarment['texture']) => { front: THREE.Material; back: THREE.Material; sleeves: THREE.Material } | null;
  /** Called once a body has been solved (its measurements are what the sliders read back). */
  onDressed?: (body: DressedBody) => void;
  /** Called whenever something moved and the scene should be drawn again. */
  onChange: () => void;
}

/** Load the morph bodies and start the worker. Rejects if either file cannot be had or workers are not available. */
export async function startMorphFigure(options: MorphFigureOptions, baseUrl: string = import.meta.env.BASE_URL): Promise<MorphFigure> {
  if (typeof Worker === 'undefined') throw new Error('no web workers');
  const [female, male] = await Promise.all(
    ['female', 'male'].map(async (sex) => {
      const response = await fetch(`${baseUrl}models/${sex}.morph.bin`);
      if (!response.ok) throw new Error(`${sex}.morph.bin: HTTP ${response.status}`);
      return response.arrayBuffer();
    }),
  );
  const worker = new Worker(new URL('./morphWorker.ts', import.meta.url), { type: 'module' });
  const topology = await new Promise<SceneTopology>((resolve, reject) => {
    worker.onerror = (e) => reject(new Error(e.message || 'the body worker failed to start'));
    worker.onmessage = (e: MessageEvent<WorkerReply>) => {
      if (e.data.type === 'ready') resolve(e.data.topology);
    };
    worker.postMessage({ type: 'init', female: female!, male: male! } satisfies WorkerRequest, [female!, male!]);
  });
  return new MorphFigure(worker, topology, options);
}

export class MorphFigure {
  readonly group = new THREE.Group();
  /** The latest body the worker answered with. */
  current: DressedBody | null = null;
  /** The solve's own time for the latest body, ms. */
  lastSolveMs = 0;

  private readonly sub: Subdivision;
  private readonly finePart: Uint8Array;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly bodyMesh: THREE.Mesh;
  private body: Spring | null = null;
  private readonly fine: Float32Array<ArrayBuffer>;
  private readonly pieces = new Map<PieceName, Piece>();
  private verdicts: ZoneVerdicts = {};
  private nextId = 1;
  private answered = 0;
  private lastTime = 0;
  private animating = false;

  constructor(
    private readonly worker: Worker,
    topology: SceneTopology,
    private readonly options: MorphFigureOptions,
  ) {
    this.sub = {
      coarseCount: topology.coarseCount,
      fineCount: topology.fineCount,
      offsets: topology.offsets,
      indices: topology.indices,
      weights: topology.weights,
      triangles: topology.triangles,
      nearest: new Uint32Array(0),
    };
    this.finePart = topology.finePart;
    this.fine = new Float32Array(topology.fineCount * 3);
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.fine, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(topology.fineCount * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(topology.fineCount * 3).fill(NEUTRAL[0]), 3));
    this.geometry.setIndex(new THREE.BufferAttribute(topology.triangles, 1));
    this.bodyMesh = new THREE.Mesh(this.geometry, options.bodyMaterial);
    this.bodyMesh.castShadow = true;
    this.bodyMesh.visible = false;
    this.bodyMesh.frustumCulled = false;
    this.group.add(this.bodyMesh);
    worker.onmessage = (e: MessageEvent<WorkerReply>) => this.receive(e.data);
  }

  /** Ask for a body (and the garment, if any, cut to it). Only the newest request is answered. */
  request(params: BodyParams, spec: GarmentSpec | null): void {
    const id = this.nextId++;
    this.worker.postMessage({ type: 'dress', id, params, spec } satisfies WorkerRequest);
  }

  setVerdicts(verdicts: ZoneVerdicts): void {
    this.verdicts = verdicts;
    if (this.current) this.recolor(this.current);
    this.options.onChange();
  }

  /** Whether the springs are still moving (the stage keeps drawing while they are). */
  get isAnimating(): boolean {
    return this.animating;
  }

  /** Advance the springs to `now` (ms) and update the geometry. Returns whether anything is still moving. */
  tick(now: number): boolean {
    if (!this.body) return false;
    const dt = Math.min(0.05, Math.max(0, (now - this.lastTime) / 1000));
    this.lastTime = now;
    let moving = this.body.step(dt);
    this.updateBody();
    for (const piece of this.pieces.values()) {
      const pieceMoving = piece.spring.step(dt);
      if (pieceMoving) moving = true;
      const position = piece.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      (position.array as Float32Array).set(piece.spring.shown);
      position.needsUpdate = true;
      const normal = piece.mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
      vertexNormals(piece.spring.shown, piece.mesh.geometry.getIndex()!.array, normal.array as Float32Array);
      normal.needsUpdate = true;
    }
    this.animating = moving;
    return moving;
  }

  dispose(): void {
    this.worker.terminate();
    this.geometry.dispose();
    for (const piece of this.pieces.values()) piece.mesh.geometry.dispose();
    this.pieces.clear();
  }

  // ---- receiving a body ---------------------------------------------------------------------------------------------

  private receive(reply: WorkerReply): void {
    if (reply.type === 'error') {
      console.warn('The body could not be solved:', reply.message);
      return;
    }
    if (reply.type !== 'dressed' || reply.id < this.answered) return;
    this.answered = reply.id;
    const body = reply.body;
    this.current = body;
    this.lastSolveMs = reply.ms;
    const first = this.body === null;
    if (first) {
      this.body = new Spring(body.coarse);
      this.bodyMesh.visible = true;
    } else {
      this.body!.target = body.coarse;
    }
    this.recolor(body);
    this.setGarment(body.garment, first);
    if (first) this.updateBody();
    this.lastTime = performance.now();
    this.animating = !first;
    this.options.onDressed?.(body);
    this.options.onChange();
  }

  private updateBody(): void {
    if (!this.body) return;
    subdividePositions(this.sub, this.body.shown, this.fine);
    (this.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    const normal = this.geometry.getAttribute('normal') as THREE.BufferAttribute;
    vertexNormals(this.fine, this.sub.triangles, normal.array as Float32Array);
    normal.needsUpdate = true;
  }

  /** Zone colours, from the body's own landmarks: the torso and legs by height, the arms along the arm. */
  private recolor(body: DressedBody): void {
    const fine = subdividePositions(this.sub, body.coarse);
    const toFraction = fractionMap(body.levels);
    const heightCm = body.levels.crown;
    const bands: Band[] = [...ZONE_BANDS.torso, ...ZONE_BANDS.leg];
    const { joints } = body;
    const armLen = Math.hypot(joints.wristL[0] - joints.shoulderL[0], joints.wristL[1] - joints.shoulderL[1], joints.wristL[2] - joints.shoulderL[2]);
    const fraction = armLen / heightCm;
    const sleeve: Band[] = [{ zone: 'sleeve', center: -fraction / 2, sigma: fraction }];
    const axis = (side: 'L' | 'R'): [number, number, number, number, number, number] => {
      const s = side === 'L' ? joints.shoulderL : joints.shoulderR;
      const w = side === 'L' ? joints.wristL : joints.wristR;
      const len = Math.hypot(w[0] - s[0], w[1] - s[1], w[2] - s[2]);
      return [s[0], s[1], s[2], (w[0] - s[0]) / len, (w[1] - s[1]) / len, (w[2] - s[2]) / len];
    };
    const axes = { L: axis('L'), R: axis('R') };
    const color = this.geometry.getAttribute('color') as THREE.BufferAttribute;
    const out = color.array as Float32Array;
    const anyVerdict = Object.values(this.verdicts).some(Boolean);
    for (let f = 0; f < this.sub.fineCount; f++) {
      const part = this.finePart[f]!;
      let rgb = NEUTRAL;
      if (anyVerdict && part !== MPART.head) {
        if (part === MPART.armL || part === MPART.armR) {
          const [sx, sy, sz, dx, dy, dz] = axes[part === MPART.armL ? 'L' : 'R'];
          const along = (fine[f * 3]! - sx) * dx + (fine[f * 3 + 1]! - sy) * dy + (fine[f * 3 + 2]! - sz) * dz;
          rgb = zoneColorAt(-along, heightCm, sleeve, this.verdicts);
        } else {
          rgb = zoneColorAt(toFraction(fine[f * 3 + 1]!), 1, bands, this.verdicts);
        }
      }
      out[f * 3] = rgb[0];
      out[f * 3 + 1] = rgb[1];
      out[f * 3 + 2] = rgb[2];
    }
    color.needsUpdate = true;
  }

  // ---- the garment --------------------------------------------------------------------------------------------------

  private setGarment(garment: DressedGarment | null, snap: boolean): void {
    const materials = garment ? this.options.garmentMaterials(garment.texture) : null;
    if (!garment || !materials) {
      for (const piece of this.pieces.values()) {
        this.group.remove(piece.mesh);
        piece.mesh.geometry.dispose();
      }
      this.pieces.clear();
      return;
    }
    const wanted: Array<[PieceName, ShellMesh | TubeMesh, THREE.Material]> = [
      ['front', garment.front, materials.front],
      ['frontEdges', garment.frontEdges, materials.front],
      ['back', garment.back, materials.back],
      ['backEdges', garment.backEdges, materials.back],
      ['sleeves', garment.sleeves, materials.sleeves],
    ];
    for (const [name, mesh, material] of wanted) {
      const piece = this.pieces.get(name);
      const uvs = 'uvs' in mesh ? mesh.uvs : null;
      // the same mesh layout as before: ease it there; a different one (a ring more or less): start it in place
      if (piece && !snap && piece.spring.shown.length === mesh.positions.length && sameIndices(piece.mesh.geometry, mesh.indices)) {
        piece.spring.target = mesh.positions;
        piece.mesh.material = material;
        if (uvs) {
          const uv = piece.mesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
          (uv.array as Float32Array).set(uvs);
          uv.needsUpdate = true;
        }
        continue;
      }
      if (piece) {
        this.group.remove(piece.mesh);
        piece.mesh.geometry.dispose();
      }
      const geometry = new THREE.BufferGeometry();
      const spring = new Spring(mesh.positions);
      geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(mesh.positions), 3).setUsage(THREE.DynamicDrawUsage));
      if (uvs) geometry.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from(uvs), 2));
      geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      geometry.computeVertexNormals();
      const m = new THREE.Mesh(geometry, material);
      m.castShadow = true;
      m.frustumCulled = false;
      this.group.add(m);
      this.pieces.set(name, { mesh: m, spring });
    }
  }
}

/**
 * Area-weighted vertex normals (three's computeVertexNormals, without its per-vertex objects: this runs every frame
 * while the body moves, over a hundred thousand triangles).
 */
export function vertexNormals(positions: ArrayLike<number>, triangles: ArrayLike<number>, out: Float32Array): Float32Array {
  out.fill(0);
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t]! * 3;
    const b = triangles[t + 1]! * 3;
    const c = triangles[t + 2]! * 3;
    const ax = positions[a]!;
    const ay = positions[a + 1]!;
    const az = positions[a + 2]!;
    const e1x = positions[b]! - ax;
    const e1y = positions[b + 1]! - ay;
    const e1z = positions[b + 2]! - az;
    const e2x = positions[c]! - ax;
    const e2y = positions[c + 1]! - ay;
    const e2z = positions[c + 2]! - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    out[a]! += nx;
    out[a + 1]! += ny;
    out[a + 2]! += nz;
    out[b]! += nx;
    out[b + 1]! += ny;
    out[b + 2]! += nz;
    out[c]! += nx;
    out[c + 1]! += ny;
    out[c + 2]! += nz;
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!) || 1;
    out[i]! /= l;
    out[i + 1]! /= l;
    out[i + 2]! /= l;
  }
  return out;
}

function sameIndices(geometry: THREE.BufferGeometry, indices: Uint32Array): boolean {
  const index = geometry.getIndex();
  if (!index || index.count !== indices.length) return false;
  const a = index.array;
  for (let i = 0; i < indices.length; i += 97) if (a[i] !== indices[i]) return false;
  return a[indices.length - 1] === indices[indices.length - 1];
}
