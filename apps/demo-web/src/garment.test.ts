import { describe, expect, it } from 'vitest';
import type { SizeChart } from '@fitting-room/fit-engine';
import { ARM_PIVOT_INSET, H, armLength, layoutY, type BodyParams } from './bodyGeometry';
import { RADIAL, bodyOutline, buildBodyModel, ringAt, ringPerimeter, ringWidth, type Ring as OutlineRing } from './bodyModel';
import {
  CHEST_BELOW_NECK,
  SLEEVE_RADIAL,
  SHORT_SLEEVE_CM,
  WAIST_BELOW_NECK,
  EDGE_THICKNESS,
  FABRIC,
  LOWEST_HEM,
  SHELL_HALF_SEGMENTS,
  buildShellEdges,
  buildShellHalf,
  buildSleeve,
  defaultLength,
  garmentSpecFromChart,
  topFrame,
  type GarmentSpec,
  type TopFrame,
} from './garment';

const body: BodyParams = {
  heightCm: 165,
  chest: 86,
  waist: 71,
  hip: 93,
  thigh: 54,
  shoulder: 39,
  sleeve: 53,
  backLength: 38,
  legLength: 95,
};

const tee: GarmentSpec = { chest: 104, shoulder: 40, length: 66 };
const model = buildBodyModel(body);

/** How far the ring reaches towards +x, cm. */
function reachX(ring: OutlineRing): number {
  return Math.max(...ring.r.map((v, k) => ring.cx + v * Math.cos((2 * Math.PI * k) / RADIAL)));
}

describe('garmentSpecFromChart', () => {
  const chart: SizeChart = {
    category: 'top',
    stretch: 'none',
    basis: 'flat',
    sleeveStyle: 'long',
    sizes: [{ label: 'M', chest: 52, shoulder: 42, sleeve: 57, length: 68 }],
  };

  it('doubles a flat width and passes lengths through as listed', () => {
    expect(garmentSpecFromChart(chart, chart.sizes[0]!)).toEqual({
      chest: 104,
      shoulder: 42,
      sleeveLength: 57,
      length: 68,
    });
  });

  it('uses a girth as listed, and honours a per-zone override', () => {
    const girth: SizeChart = { ...chart, basis: 'girth' };
    expect(garmentSpecFromChart(girth, { label: 'M', chest: 104, waist: 90 })?.chest).toBe(104);
    const mixed: SizeChart = { ...chart, basisByZone: { waist: 'girth' } };
    const spec = garmentSpecFromChart(mixed, { label: 'M', chest: 52, waist: 90, hip: 50 });
    expect(spec).toMatchObject({ chest: 104, waist: 90, hip: 100 });
  });

  it('ignores the sleeve of a short-sleeved chart, as the fit engine does', () => {
    const short: SizeChart = { ...chart, sleeveStyle: undefined };
    expect(garmentSpecFromChart(short, chart.sizes[0]!)?.sleeveLength).toBeUndefined();
  });

  it('draws nothing it cannot: no chest, or not a top', () => {
    expect(garmentSpecFromChart(chart, { label: 'M', shoulder: 42 })).toBeNull();
    expect(garmentSpecFromChart({ ...chart, category: 'bottom' }, chart.sizes[0]!)).toBeNull();
    expect(garmentSpecFromChart({ ...chart, category: 'dress' }, chart.sizes[0]!)).toBeNull();
  });
});

describe('topFrame', () => {
  it('hangs the hem the charted length below the base of the neck', () => {
    const f = topFrame(body, tee);
    expect(f.neckY).toBeCloseTo(layoutY(body, H.neckBase), 6);
    expect(f.hemY).toBeCloseTo(f.neckY - 66, 6);
    expect(f.rings[0]!.y).toBeCloseTo(f.hemY, 6);
    expect(f.rings.at(-1)!.y).toBeCloseTo(f.neckY, 6);
    expect(f.lengthCm).toBe(66);
  });

  it('follows the body when back or leg length stretch it', () => {
    const tall = { ...body, backLength: 50 };
    expect(topFrame(tall, tee).neckY).toBeCloseTo(layoutY(tall, H.neckBase), 6);
    expect(topFrame(tall, tee).neckY).toBeGreaterThan(topFrame(body, tee).neckY);
    const longLegs = { ...body, legLength: 110 };
    expect(topFrame(longLegs, tee).neckY).toBeCloseTo(topFrame(body, tee).neckY + 15, 6);
  });

  it('never lets the hem drop where the legs would poke through', () => {
    const f = topFrame(body, { chest: 104, length: 120 });
    expect(f.hemY).toBeCloseTo(layoutY(body, LOWEST_HEM), 6);
    expect(f.lengthCm).toBe(120); // the nominal length is kept for the texture
  });

  it('without a charted length, uses back length plus a default', () => {
    expect(defaultLength(body)).toBe(38 + 26);
    expect(topFrame(body, { chest: 104 }).lengthCm).toBe(64);
  });

  it('is as wide at the waist and hip as at the chest when the chart lists only the chest (a straight cut)', () => {
    const f = topFrame(body, tee);
    const at = (y: number) => f.rings.find((r) => Math.abs(r.y - y) < 1e-6)!;
    expect(at(layoutY(body, H.neckBase) - WAIST_BELOW_NECK).girth).toBeCloseTo(104, 6);
    expect(at(layoutY(body, H.neckBase) - CHEST_BELOW_NECK).girth).toBeCloseTo(104, 6);
    expect(f.hemFlatWidthCm).toBeCloseTo(52, 6);
    expect(f.texWidthCm).toBeCloseTo(52, 6);
  });

  it('shapes the garment by the charted waist and hip when it lists them', () => {
    const f = topFrame(body, { chest: 104, waist: 88, hip: 100, length: 66 });
    const at = (y: number) => f.rings.find((r) => Math.abs(r.y - y) < 1e-6)!;
    expect(at(layoutY(body, H.neckBase) - WAIST_BELOW_NECK).girth).toBeCloseTo(88, 6);
    expect(f.hemFlatWidthCm).toBeCloseTo(50, 6);
  });

  describe('rings', () => {
    const chestY = layoutY(body, H.neckBase) - CHEST_BELOW_NECK;
    const frameRing = (f: TopFrame, y: number) => f.rings.find((r) => Math.abs(r.y - y) < 1e-6)!;

    it('have the charted circumference where the garment is looser than the body', () => {
      const r = frameRing(topFrame(body, tee), chestY);
      expect(ringPerimeter(r.r)).toBeCloseTo(104, 0);
    });

    it('hug the body instead of cutting into it where the garment is tighter', () => {
      const r = frameRing(topFrame(body, { chest: 70, length: 66 }), chestY);
      const outline = bodyOutline(model, chestY);
      // it clears the body by at least the fabric's thickness, and hugs it: where the body's outline slopes the cloth
      // also clears it a little above and below, so it may stand a little further out there
      r.r.forEach((v, k) => {
        expect(v).toBeGreaterThanOrEqual(outline.r[k]! + FABRIC - 1e-9);
        expect(v).toBeLessThan(outline.r[k]! + FABRIC + 0.6);
      });
    });

    it('never fall inside the body anywhere along the shell', () => {
      for (const chest of [60, 86, 104, 140]) {
        const f = topFrame(body, { chest, shoulder: 30, length: 70 });
        for (const ring of f.rings) {
          const outline = bodyOutline(model, ring.y);
          ring.r.forEach((v, k) => {
            expect(Number.isFinite(v)).toBe(true);
            expect(v).toBeGreaterThanOrEqual(outline.r[k]! + FABRIC - 1e-9);
          });
        }
      }
    });

    it('stay outside the body between the rings too, not only at them (no chord cuts across a bulge)', () => {
      for (const sex of ['female', 'male', 'unspecified'] as const) {
        const p: BodyParams = { ...body, sex };
        const m = buildBodyModel(p);
        const f = topFrame(p, { chest: 104, shoulder: 40, length: 66 }, m);
        for (let y = f.hemY + 0.1; y < f.neckY; y += 0.25) {
          let i = 0;
          while (i < f.rings.length - 2 && y > f.rings[i + 1]!.y) i++;
          const [a, b] = [f.rings[i]!, f.rings[i + 1]!];
          const t = (y - a.y) / (b.y - a.y);
          const raw = ringAt(m.torso, y);
          for (let k = 0; k < RADIAL; k++) {
            const shell = a.r[k]! + (b.r[k]! - a.r[k]!) * t;
            expect(shell).toBeGreaterThanOrEqual(raw.r[k]! - 0.05);
          }
        }
      }
    });

    it('measure the body by its convex outline, which contains every point of the body', () => {
      for (const y of [layoutY(body, H.hip), layoutY(body, H.waist), layoutY(body, H.chest), layoutY(body, H.neckBase)]) {
        const outline = bodyOutline(model, y);
        const raw = ringAt(model.torso, y);
        raw.r.forEach((v, k) => expect(outline.r[k]!).toBeGreaterThanOrEqual(v - 1e-9));
        // and it has no hollows: every turn of the outline bends the same way
        const pts = outline.r.map((v, k): [number, number] => [v * Math.cos((2 * Math.PI * k) / RADIAL), v * Math.sin((2 * Math.PI * k) / RADIAL)]);
        for (let k = 0; k < RADIAL; k++) {
          const [a, b, c] = [pts[k]!, pts[(k + 1) % RADIAL]!, pts[(k + 2) % RADIAL]!];
          expect((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])).toBeGreaterThanOrEqual(-1e-6);
        }
      }
    });

    it('end the body panels at the shoulders, and stay outside a narrower garment', () => {
      const shoulderY = layoutY(body, H.shoulder);
      const half = (f: TopFrame): number => ringWidth(frameRing(f, shoulderY).r) / 2;
      // the panels end at the shoulder point (the sleeve's top carries on over it), however wide the garment's
      // shoulders: the rest lies down the arm (buildSleeve), not out as a shelf
      expect(half(topFrame(body, { ...tee, shoulder: 46 }))).toBeCloseTo(half(topFrame(body, { ...tee, shoulder: 40 })), 6);
      expect(half(topFrame(body, { ...tee, shoulder: 46 }))).toBeLessThan(39 / 2 + 1);
      // a garment narrower than the body's 39 cm shoulders cannot be narrower than the body
      expect(half(topFrame(body, { ...tee, shoulder: 30 }))).toBeGreaterThanOrEqual(19.5);
    });

    it('enclose the legs where a long hem reaches below the crotch', () => {
      const f = topFrame(body, { chest: 90, length: 80 });
      const hem = f.rings[0]!;
      expect(hem.y).toBeLessThan(layoutY(body, H.crotch));
      // legs sit side by side: the shell must reach past the outer edge of each leg
      // (the shell is sampled at fixed angles, so it can fall a hair short of the fabric gap along x)
      expect(reachX(hem)).toBeGreaterThanOrEqual(reachX(ringAt(model.legL, hem.y)) + FABRIC * 0.9);
    });
  });
});

/** Outward-facing check for triangles: the normal points away from the vertical axis at the triangle's centre. */
function facesOutward(positions: Float32Array, indices: Uint32Array): { total: number; outward: number } {
  let total = 0;
  let outward = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [i, j, k] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
    const p = (n: number): [number, number, number] => [positions[n * 3]!, positions[n * 3 + 1]!, positions[n * 3 + 2]!];
    const [a, b, c] = [p(i), p(j), p(k)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
    if (Math.hypot(n[0], n[1], n[2]) < 1e-9) continue; // a degenerate sliver
    const cx = (a[0] + b[0] + c[0]) / 3;
    const cz = (a[2] + b[2] + c[2]) / 3;
    total++;
    if (n[0] * cx + n[2] * cz > 0) outward++;
  }
  return { total, outward };
}

describe('buildShellHalf', () => {
  const frame = topFrame(body, tee);
  const front = buildShellHalf(frame, 'front');
  const back = buildShellHalf(frame, 'back');
  const perRing = SHELL_HALF_SEGMENTS + 1;
  const n = SHELL_HALF_SEGMENTS;

  it('puts the front panel in front of each ring\'s centre and the back panel behind it, meeting at the side seams', () => {
    for (let r = 0; r < frame.rings.length; r++) {
      const { cz } = frame.rings[r]!;
      for (let k = 0; k <= n; k++) {
        const i = r * perRing + k;
        expect(front.positions[i * 3 + 2]!).toBeGreaterThanOrEqual(cz - 1e-4);
        expect(back.positions[i * 3 + 2]!).toBeLessThanOrEqual(cz + 1e-4);
      }
      for (const k of [0, n]) {
        const i = r * perRing + k;
        expect(front.positions[i * 3]!).toBeCloseTo(back.positions[i * 3]!, 4);
        expect(front.positions[i * 3 + 2]!).toBeCloseTo(cz, 4);
        expect(back.positions[i * 3 + 2]!).toBeCloseTo(cz, 4);
      }
    }
  });

  it('faces outwards, front and back, so lighting is right', () => {
    for (const mesh of [front, back]) {
      const { total, outward } = facesOutward(mesh.positions, mesh.indices);
      expect(total).toBeGreaterThan(100);
      expect(outward).toBe(total);
    }
  });

  it('maps the centre of a panel to the middle of the texture and its seams to the panel edges', () => {
    const r = frame.rings.findIndex((ring) => Math.abs(ring.y - (layoutY(body, H.neckBase) - CHEST_BELOW_NECK)) < 1e-6);
    const ring = frame.rings[r]!;
    const edge = ring.girth / 4 / frame.texWidthCm; // half the flat width, as a share of the texture
    const u = (mesh: typeof front, k: number): number => mesh.uvs[(r * perRing + k) * 2]!;
    expect(u(front, n / 2)).toBeCloseTo(0.5, 6);
    expect(u(front, 0)).toBeCloseTo(0.5 - edge, 6);
    expect(u(front, n)).toBeCloseTo(0.5 + edge, 6);
    // seen from behind, left and right swap
    expect(u(back, n / 2)).toBeCloseTo(0.5, 6);
    expect(u(back, 0)).toBeCloseTo(0.5 + edge, 6);
    expect(u(back, n)).toBeCloseTo(0.5 - edge, 6);
    // a straight cut at its widest: the panel fills the whole texture
    expect(edge).toBeCloseTo(0.5, 6);
  });

  it('runs v from 1 at the base of the neck to 0 at the hem, and u increases from the left seam to the right', () => {
    const v = (mesh: typeof front, r: number): number => mesh.uvs[(r * perRing) * 2 + 1]!;
    expect(v(front, frame.rings.length - 1)).toBeCloseTo(1, 6);
    expect(v(front, 0)).toBeCloseTo(0, 6);
    for (let r = 1; r < frame.rings.length; r++) expect(v(front, r)).toBeGreaterThan(v(front, r - 1));
    for (let k = 1; k <= n; k++) {
      expect(front.uvs[k * 2]!).toBeGreaterThan(front.uvs[(k - 1) * 2]!);
      expect(back.uvs[k * 2]!).toBeLessThan(back.uvs[(k - 1) * 2]!);
    }
  });

  it('keeps the panel mapped to the flat width even where the shell hugs a larger body', () => {
    // garment tighter than the body: the shell is bigger than the garment, the panel still spans seam to seam
    const f = topFrame(body, { chest: 70, length: 66 });
    const half = buildShellHalf(f, 'front');
    const r = f.rings.findIndex((ring) => Math.abs(ring.y - (layoutY(body, H.neckBase) - CHEST_BELOW_NECK)) < 1e-6);
    expect(half.uvs[(r * perRing) * 2]!).toBeCloseTo(0.5 - f.rings[r]!.girth / 4 / f.texWidthCm, 6);
  });
});

describe('buildSleeve', () => {
  const reach = armLength(body);

  it('ends a long sleeve at the charted length, measured from the shoulder seam, its cuff no lower than the wrist', () => {
    const short = buildSleeve(body, { chest: 104, sleeveLength: reach - 5 + ARM_PIVOT_INSET });
    expect(short.cuffY).toBeCloseTo(-(reach - 5), 6);
    expect(short.extra).toBe(0);
    // longer than the arm: the cuff stops at the wrist and the rest is length that gathers above it once draped
    const long = buildSleeve(body, { chest: 104, sleeveLength: reach + 3 + ARM_PIVOT_INSET });
    expect(long.cuffY).toBeCloseTo(-reach, 6);
    expect(long.extra).toBeCloseTo(3, 6);
  });

  it('keeps a long sleeve from gathering without end, and from vanishing', () => {
    expect(buildSleeve(body, { chest: 104, sleeveLength: 90 }).extra).toBeCloseTo(12, 6);
    expect(buildSleeve(body, { chest: 104, sleeveLength: 5 }).cuffY).toBeCloseTo(-8, 6);
  });

  it('makes a short sleeve when the chart gives no sleeve length', () => {
    expect(buildSleeve(body, { chest: 104 }).cuffY).toBeCloseTo(-SHORT_SLEEVE_CM, 6);
  });

  it('reaches from the cuff over the top of the arm, and not above the shoulder seam by more than a dome', () => {
    const s = buildSleeve(body, { chest: 104, sleeveLength: 57 });
    const ys = Array.from({ length: s.positions.length / 3 }, (_, i) => s.positions[i * 3 + 1]!);
    const seamY = layoutY(body, H.shoulder) - model.pivot.y; // in the arm's own coordinates
    const armTop = model.armL.at(-1)!.y;
    expect(Math.min(...ys)).toBeCloseTo(s.cuffY, 6);
    expect(Math.max(...ys)).toBeGreaterThan(armTop); // the dome covers the arm's own top
    expect(Math.max(...ys)).toBeLessThan(armTop + 1.5);
    expect(Math.max(...ys)).toBeLessThan(seamY + 1);
  });

  it('closes over at the top: the cap is narrower than the sleeve just below it', () => {
    const s = buildSleeve(body, { chest: 104, sleeveLength: 57 });
    const n = s.positions.length / 3;
    const ys = Array.from({ length: n }, (_, i) => s.positions[i * 3 + 1]!);
    const top = Math.max(...ys);
    const width = (lo: number, hi: number): number => {
      let m = 0;
      for (let i = 0; i < n; i++) if (ys[i]! >= lo && ys[i]! <= hi) m = Math.max(m, Math.hypot(s.positions[i * 3]!, s.positions[i * 3 + 2]!));
      return m;
    };
    expect(width(top - 0.01, top)).toBeLessThan(width(top - 8, top - 6));
  });

  it('turns its cuff inwards, so that the edge has a thickness', () => {
    const s = buildSleeve(body, { chest: 104, sleeveLength: 57 });
    const n = s.positions.length / 3;
    let outer = 0;
    let inner = Infinity;
    for (let i = 0; i < n; i++) {
      const y = s.positions[i * 3 + 1]!;
      const r = Math.hypot(s.positions[i * 3]!, s.positions[i * 3 + 2]!);
      if (Math.abs(y - s.cuffY) < 1e-6) outer = Math.max(outer, r);
      else if (y > s.cuffY && y < s.cuffY + 0.2) inner = Math.min(inner, r);
    }
    expect(inner).toBeLessThan(outer);
  });

  it('is wider than the arm, and wider still on a looser garment', () => {
    const widest = (chest: number): number => {
      const s = buildSleeve(body, { chest, sleeveLength: 57 });
      let m = 0;
      for (let i = 0; i < s.positions.length / 3; i++) m = Math.max(m, Math.hypot(s.positions[i * 3]!, s.positions[i * 3 + 2]!));
      return m;
    };
    const armRadius = (body.chest * 0.29) / (2 * Math.PI); // the model's upper arm is 29% of the chest
    expect(widest(90)).toBeGreaterThan(armRadius);
    expect(widest(130)).toBeGreaterThan(widest(100));
    expect(widest(200)).toBeLessThanOrEqual(widest(300) + 1e-9); // the looseness is capped
  });

  it('faces outwards', () => {
    const s = buildSleeve(body, { chest: 104, sleeveLength: 57 });
    const { total, outward } = facesOutward(s.positions, s.indices);
    expect(total).toBeGreaterThan(100);
    // the cap at the top faces up (and, as it leans in with the shoulder cap, partly towards the axis this test measures
    // from), and the cuff's turned-in band faces inwards: allow for those rings of triangles
    expect(outward).toBeGreaterThanOrEqual(total - 130);
  });
});

describe('buildShellEdges', () => {
  const frame = topFrame(body, tee);

  it('has a band at the hem and one at the neckline, on the same layout as a shell half', () => {
    for (const side of ['front', 'back'] as const) {
      const edges = buildShellEdges(frame, side);
      const perRow = SHELL_HALF_SEGMENTS + 1;
      expect(edges.positions.length / 3).toBe(4 * perRow);
      expect(edges.uvs.length / 2).toBe(4 * perRow);
      expect(edges.indices.length).toBe(2 * SHELL_HALF_SEGMENTS * 6);
    }
  });

  it('turns inwards by the edge thickness: the inner edge sits inside the outer one, on the same side', () => {
    const edges = buildShellEdges(frame, 'front');
    const perRow = SHELL_HALF_SEGMENTS + 1;
    const mid = Math.floor(SHELL_HALF_SEGMENTS / 2); // the centre of the front panel
    const z = (row: number): number => edges.positions[(row * perRow + mid) * 3 + 2]!;
    expect(z(1)).toBeLessThan(z(0)); // hem: the inner edge is closer to the body's axis than the outer
    expect(z(2)).toBeLessThan(z(3)); // neckline likewise
    expect(z(0) - z(1)).toBeCloseTo(EDGE_THICKNESS, 4);
  });

  it('keeps the hem band at the hem and the neckline band at the neck', () => {
    const edges = buildShellEdges(frame, 'back');
    const perRow = SHELL_HALF_SEGMENTS + 1;
    const y = (row: number): number => edges.positions[row * perRow * 3 + 1]!;
    expect(y(0)).toBeCloseTo(frame.hemY, 4); // positions are stored as float32
    expect(y(1)).toBeGreaterThan(y(0));
    expect(y(3)).toBeCloseTo(frame.neckY, 4);
    expect(y(2)).toBeLessThan(y(3));
  });
});

describe('a size is the same cloth on every body', () => {
  const shirt: GarmentSpec = { chest: 112, shoulder: 46, length: 70, sleeveLength: 60 };
  const slim = body;
  const broad: BodyParams = { ...body, heightCm: 182, chest: 100, waist: 88, hip: 102, shoulder: 44, sleeve: 60, backLength: 44, legLength: 104 };
  const big: BodyParams = { ...body, chest: 124, waist: 112, hip: 118 };
  // the garment's own girth a given distance below the neck
  const ownGirth = (p: BodyParams, below: number): number => {
    const f = topFrame(p, shirt);
    const ring = f.rings.find((r) => Math.abs(r.y - (f.neckY - below)) < 1e-6)!;
    return ringPerimeter(ring.cut);
  };
  const sleeveGirths = (p: BodyParams): number[] => {
    const s = buildSleeve(p, shirt);
    const per = SLEEVE_RADIAL + 1;
    const out: number[] = [];
    const rings = Math.floor((s.pattern.length / 3 - 1) / per);
    // the cuff, and the top of the sleeve (below the dome over the shoulder)
    for (const r of [1, rings - 4]) {
      let g = 0;
      for (let k = 0; k < SLEEVE_RADIAL; k++) {
        const a = (r * per + k) * 3;
        const b = (r * per + k + 1) * 3;
        g += Math.hypot(s.pattern[a]! - s.pattern[b]!, s.pattern[a + 2]! - s.pattern[b + 2]!);
      }
      out.push(g);
    }
    return out;
  };

  it('has the same girths, whoever wears it', () => {
    for (const below of [CHEST_BELOW_NECK, WAIST_BELOW_NECK, 0]) {
      expect(ownGirth(broad, below)).toBeCloseTo(ownGirth(slim, below), 1);
      expect(ownGirth(big, below)).toBeCloseTo(ownGirth(slim, below), 1);
    }
    expect(ownGirth(slim, CHEST_BELOW_NECK)).toBeCloseTo(112, 0);
  });

  it('is stretched over a body bigger than it, not cut bigger', () => {
    const f = topFrame(big, shirt);
    const ring = f.rings.find((r) => Math.abs(r.y - (f.neckY - CHEST_BELOW_NECK)) < 1e-6)!;
    expect(ringPerimeter(ring.r)).toBeGreaterThan(ringPerimeter(ring.cut) + 4);
  });

  it('has the same sleeves, whoever wears it', () => {
    const a = sleeveGirths(slim);
    sleeveGirths(broad).forEach((g, i) => expect(g).toBeCloseTo(a[i]!, 1));
    sleeveGirths(big).forEach((g, i) => expect(g).toBeCloseTo(a[i]!, 1));
  });

  it('has the same sleeve length, whoever wears it: a shorter arm gathers more of it', () => {
    const cloth = (p: BodyParams): number => {
      const s = buildSleeve(p, shirt);
      return -s.cuffY + s.extra;
    };
    // the garment's shoulders (46 cm) reach past the body's down the arm: broad's shoulders are 5 cm wider than slim's,
    // so 2.5 cm less of each side lies down the arm
    expect(cloth(broad)).toBeCloseTo(cloth(slim) - 2.5, 6);
  });
});

describe('the neckline', () => {
  const f = topFrame(body, { chest: 110, shoulder: 44, length: 70 });
  const n = SHELL_HALF_SEGMENTS;
  const topRow = (mesh: { positions: Float32Array }): number[] => {
    const rows = mesh.positions.length / 3 / (n + 1);
    return Array.from({ length: n + 1 }, (_, k) => mesh.positions[((rows - 1) * (n + 1) + k) * 3 + 1]!);
  };

  it('dips in a U at the front, a little at the back, and meets the base of the neck at the sides', () => {
    const front = topRow(buildShellHalf(f, 'front'));
    const back = topRow(buildShellHalf(f, 'back'));
    expect(front[n / 2]).toBeCloseTo(f.neckY - f.frontNeckDrop, 4);
    expect(back[n / 2]).toBeCloseTo(f.neckY - f.backNeckDrop, 4);
    expect(f.frontNeckDrop).toBeGreaterThan(f.backNeckDrop * 3);
    expect(front[0]).toBeCloseTo(f.neckY, 4);
    // lowest at the centre, rising steadily to the sides
    for (let k = 1; k <= n / 2; k++) expect(front[k]!).toBeLessThanOrEqual(front[k - 1]! + 1e-9);
  });

  it('has its edge band along it', () => {
    const edges = buildShellEdges(f, 'front');
    const outer = (k: number) => edges.positions[(3 * (n + 1) + k) * 3 + 1]!;
    expect(outer(n / 2)).toBeCloseTo(f.neckY - f.frontNeckDrop, 4);
    expect(outer(0)).toBeCloseTo(f.neckY, 4);
  });
});
