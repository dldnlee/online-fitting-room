/**
 * The body solver's worker: it takes body parameters (and the worn garment's size) and answers with the posed body and
 * the garment cut to it (morphScene.ts), so a slider drag never stalls the page. Requests that arrive while it is busy
 * are coalesced: only the newest one is answered.
 */
import type { BodyParams } from './bodyGeometry';
import type { GarmentSpec } from './garment';
import { parseMorph } from './morphData';
import { MorphScene, type DressedBody } from './morphScene';

export type WorkerRequest =
  | { type: 'init'; female: ArrayBuffer; male: ArrayBuffer }
  | { type: 'dress'; id: number; params: BodyParams; spec: GarmentSpec | null };

export type WorkerReply =
  | { type: 'ready'; topology: ReturnType<MorphScene['topology']> }
  | { type: 'dressed'; id: number; body: DressedBody; ms: number }
  | { type: 'error'; id: number; message: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerReply, transfer?: Transferable[]): void;
};

let scene: MorphScene | null = null;
let pending: Extract<WorkerRequest, { type: 'dress' }> | null = null;
let scheduled = false;
let settleTimer: ReturnType<typeof setTimeout> | null = null;

/** How long the requests must pause before the garment is draped, ms (a drag sends one every frame or so). */
const SETTLE_AFTER = 120;

function answer(request: Extract<WorkerRequest, { type: 'dress' }>, hangs: boolean): void {
  if (!scene) return;
  try {
    const start = performance.now();
    const body = scene.dress(request.params, request.spec, hangs);
    const transfer: Transferable[] = [body.coarse.buffer];
    if (body.garment) {
      const g = body.garment;
      for (const mesh of [g.front, g.frontEdges, g.back, g.backEdges]) transfer.push(mesh.positions.buffer, mesh.uvs.buffer, mesh.indices.buffer);
      transfer.push(g.sleeves.positions.buffer, g.sleeves.indices.buffer);
    }
    ctx.postMessage({ type: 'dressed', id: request.id, body, ms: performance.now() - start }, transfer);
  } catch (error) {
    ctx.postMessage({ type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Answer the newest request at once with the garment as cut, then, once the requests pause, again with it draped as
 * cloth (several times slower). A slider stays quick to follow, and the page eases from one to the other, so the
 * cloth is seen to drop onto the body.
 */
function work(): void {
  scheduled = false;
  const request = pending;
  pending = null;
  if (!request || !scene) return;
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = null;
  answer(request, false);
  if (request.spec === null) return;
  settleTimer = setTimeout(() => {
    settleTimer = null;
    if (!pending) answer(request, true);
  }, SETTLE_AFTER);
}

ctx.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    scene = new MorphScene({ female: parseMorph(msg.female), male: parseMorph(msg.male) });
    const t = scene.topology();
    // copies: the scene keeps its own
    const topology = {
      ...t,
      offsets: t.offsets.slice(),
      indices: t.indices.slice(),
      weights: t.weights.slice(),
      triangles: t.triangles.slice(),
      finePart: t.finePart.slice(),
    };
    ctx.postMessage({ type: 'ready', topology }, [
      topology.offsets.buffer,
      topology.indices.buffer,
      topology.weights.buffer,
      topology.triangles.buffer,
      topology.finePart.buffer,
    ]);
    if (pending && !scheduled) {
      scheduled = true;
      setTimeout(work, 0);
    }
    return;
  }
  pending = msg;
  if (scene && !scheduled) {
    scheduled = true;
    setTimeout(work, 0);
  }
};
