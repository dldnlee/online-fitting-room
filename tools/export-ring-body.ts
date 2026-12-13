/**
 * Dump the ring model of a default body, part by part, for tools/blender/make_skin.py.
 *
 *   npx tsx tools/export-ring-body.ts <outDir>
 *
 * writes <outDir>/female.rings.json and <outDir>/male.rings.json. Each file holds the six parts the mannequin is built
 * from (torso, both legs, both arms, head) as stacks of rings in the part's own frame, the transform that puts an arm
 * where it hangs, and `surface`: the index range of the rings that are the part's visible surface (the top rings of a
 * leg are plugs sunk inside the pelvis). Units: cm; x lateral, y up, z front.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { armAngleRad, type BodyParams } from '../apps/demo-web/src/bodyGeometry';
import { buildBodyModel, type Ring } from '../apps/demo-web/src/bodyModel';
import { SKIN_BASE_PARAMS } from '../apps/demo-web/src/skin';

const outDir = process.argv[2];
if (!outDir) throw new Error('usage: tsx tools/export-ring-body.ts <outDir>');
mkdirSync(outDir, { recursive: true });

// the bodies the skins are fused at; the demo (skin.ts) puts them back from the same ones
const DEFAULTS: Record<'female' | 'male', BodyParams> = SKIN_BASE_PARAMS;

const round = (v: number): number => Math.round(v * 1e5) / 1e5;
const ringOut = (r: Ring) => ({ y: round(r.y), cx: round(r.cx), cz: round(r.cz), r: r.r.map(round) });

for (const sex of ['female', 'male'] as const) {
  const p = DEFAULTS[sex];
  const m = buildBodyModel(p);
  const angle = armAngleRad(p);
  const legSurface = (rings: Ring[]): number => {
    let last = 0;
    rings.forEach((r, i) => {
      if (r.y <= m.legSeamY + 1e-6) last = i;
    });
    return last;
  };
  const parts = [
    { name: 'torso', rings: m.torso, surface: [0, m.torso.length - 1] },
    { name: 'legL', rings: m.legL, surface: [0, legSurface(m.legL)] },
    { name: 'legR', rings: m.legR, surface: [0, legSurface(m.legR)] },
    { name: 'armL', rings: m.armL, surface: [0, m.armL.length - 1], pivot: [m.pivot.x, m.pivot.y, m.pivot.z], angleZ: angle },
    { name: 'armR', rings: m.armR, surface: [0, m.armR.length - 1], pivot: [-m.pivot.x, m.pivot.y, m.pivot.z], angleZ: -angle },
    { name: 'head', rings: m.head.rings, surface: [0, m.head.rings.length - 1] },
  ].map((part) => ({ ...part, rings: part.rings.map(ringOut) }));
  const file = join(outDir, `${sex}.rings.json`);
  writeFileSync(file, JSON.stringify({ sex, radial: 64, params: p, parts }));
  console.log(`${file}: ${parts.map((q) => `${q.name} ${q.rings.length}`).join(', ')}`);
}
