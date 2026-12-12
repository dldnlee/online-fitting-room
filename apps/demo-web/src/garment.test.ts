import { describe, expect, it } from 'vitest';
import type { SizeChart } from '@fitting-room/fit-engine';
import {
  ARM_PIVOT_INSET,
  H,
  armLength,
  armSections,
  ellipsePerimeter,
  ellipseSemiAxes,
  girthAt,
  layoutY,
  legOffsetX,
  legSections,
  type BodyParams,
} from './bodyGeometry';
import {
  FABRIC,
  LOWEST_HEM,
  SHELL_HALF_SEGMENTS,
  SHORT_SLEEVE_FRACTION,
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
    expect(at(layoutY(body, H.waist)).girth).toBeCloseTo(104, 6);
    expect(at(layoutY(body, H.chest)).girth).toBeCloseTo(104, 6);
    expect(f.hemFlatWidthCm).toBeCloseTo(52, 6);
    expect(f.texWidthCm).toBeCloseTo(52, 6);
  });

  it('shapes the garment by the charted waist and hip when it lists them', () => {
    const f = topFrame(body, { chest: 104, waist: 88, hip: 100, length: 66 });
    const at = (y: number) => f.rings.find((r) => Math.abs(r.y - y) < 1e-6)!;
    expect(at(layoutY(body, H.waist)).girth).toBeCloseTo(88, 6);
    expect(f.hemFlatWidthCm).toBeCloseTo(50, 6);
  });

  describe('rings', () => {
    const chestY = layoutY(body, H.chest);
    const ringAt = (f: TopFrame, y: number) => f.rings.find((r) => Math.abs(r.y - y) < 1e-6)!;

    it('have the charted circumference where the garment is looser than the body', () => {
      const r = ringAt(topFrame(body, tee), chestY);
      expect(ellipsePerimeter(r.a, r.b)).toBeCloseTo(104, 0);
    });

    it('hug the body instead of cutting into it where the garment is tighter', () => {
      const r = ringAt(topFrame(body, { chest: 70, length: 66 }), chestY);
      const bodyAxes = ellipseSemiAxes(body.chest, 1.4);
      expect(r.a).toBeCloseTo(bodyAxes.a + FABRIC, 6);
      expect(r.b).toBeCloseTo(bodyAxes.b + FABRIC, 6);
    });

    it('never fall inside the body anywhere along the shell', () => {
      for (const chest of [60, 86, 104, 140]) {
        const f = topFrame(body, { chest, shoulder: 30, length: 70 });
        for (const r of f.rings) {
          expect(r.a).toBeGreaterThan(0);
          expect(r.b).toBeGreaterThan(0);
        }
        const r = ringAt(f, chestY);
        const bodyAxes = ellipseSemiAxes(body.chest, 1.4);
        expect(r.a).toBeGreaterThanOrEqual(bodyAxes.a + FABRIC - 1e-9);
        expect(r.b).toBeGreaterThanOrEqual(bodyAxes.b + FABRIC - 1e-9);
      }
    });

    it('have the charted shoulder width at the shoulders, and stay outside a narrower garment', () => {
      const shoulderY = layoutY(body, H.shoulder);
      expect(ringAt(topFrame(body, { ...tee, shoulder: 46 }), shoulderY).a).toBeCloseTo(23, 6);
      // a garment narrower than the body's 39 cm shoulders cannot be narrower than the body
      expect(ringAt(topFrame(body, { ...tee, shoulder: 30 }), shoulderY).a).toBeGreaterThanOrEqual(19.5);
    });

    it('enclose the legs where a long hem reaches below the crotch', () => {
      const f = topFrame(body, { chest: 90, length: 80 });
      const hem = f.rings[0]!;
      expect(hem.y).toBeLessThan(layoutY(body, H.crotch));
      // legs sit side by side: the shell must reach past the outer edge of each leg
      const outerLeg = legOffsetX(body) + girthAt(legSections(body), hem.y) / (2 * Math.PI);
      expect(hem.a).toBeGreaterThanOrEqual(outerLeg + FABRIC - 1e-9);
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

  it('puts the front panel at z >= 0 and the back panel at z <= 0, meeting at the side seams', () => {
    for (let i = 0; i < front.positions.length / 3; i++) {
      expect(front.positions[i * 3 + 2]!).toBeGreaterThanOrEqual(-1e-6);
      expect(back.positions[i * 3 + 2]!).toBeLessThanOrEqual(1e-6);
    }
    for (let r = 0; r < frame.rings.length; r++) {
      for (const k of [0, n]) {
        const i = r * perRing + k;
        expect(front.positions[i * 3]!).toBeCloseTo(back.positions[i * 3]!, 6);
        expect(front.positions[i * 3 + 2]!).toBeCloseTo(0, 6);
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
    const r = frame.rings.findIndex((ring) => Math.abs(ring.y - layoutY(body, H.chest)) < 1e-6);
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
    const r = f.rings.findIndex((ring) => Math.abs(ring.y - layoutY(body, H.chest)) < 1e-6);
    expect(half.uvs[(r * perRing) * 2]!).toBeCloseTo(0.5 - f.rings[r]!.girth / 4 / f.texWidthCm, 6);
  });
});

describe('buildSleeve', () => {
  const reach = armLength(body);

  it('ends a long sleeve at the charted length, measured from the shoulder seam', () => {
    expect(buildSleeve(body, { chest: 104, sleeveLength: 57 }).cuffY).toBeCloseTo(-(57 - ARM_PIVOT_INSET), 6);
  });

  it('keeps a long sleeve from running far past the wrist, and from vanishing', () => {
    expect(buildSleeve(body, { chest: 104, sleeveLength: 90 }).cuffY).toBeCloseTo(-(reach + 4), 6);
    expect(buildSleeve(body, { chest: 104, sleeveLength: 5 }).cuffY).toBeCloseTo(-8, 6);
  });

  it('makes a short sleeve when the chart gives no sleeve length', () => {
    expect(buildSleeve(body, { chest: 104 }).cuffY).toBeCloseTo(-SHORT_SLEEVE_FRACTION * reach, 6);
  });

  it('reaches from the cuff up to the top of the arm', () => {
    const s = buildSleeve(body, { chest: 104, sleeveLength: 57 });
    const ys = Array.from({ length: s.positions.length / 3 }, (_, i) => s.positions[i * 3 + 1]!);
    expect(Math.min(...ys)).toBeCloseTo(s.cuffY, 6);
    expect(Math.max(...ys)).toBeCloseTo(Math.max(...armSections(body).map((a) => a.y)), 6);
  });

  it('is wider than the arm, and wider still on a looser garment', () => {
    const widest = (chest: number): number => {
      const s = buildSleeve(body, { chest, sleeveLength: 57 });
      let m = 0;
      for (let i = 0; i < s.positions.length / 3; i++) m = Math.max(m, Math.hypot(s.positions[i * 3]!, s.positions[i * 3 + 2]!));
      return m;
    };
    const armRadius = (body.chest * 0.31) / (2 * Math.PI);
    expect(widest(90)).toBeGreaterThan(armRadius);
    expect(widest(130)).toBeGreaterThan(widest(100));
    expect(widest(200)).toBeLessThanOrEqual(widest(300) + 1e-9); // the looseness is capped
  });

  it('faces outwards', () => {
    const s = buildSleeve(body, { chest: 104, sleeveLength: 57 });
    const { total, outward } = facesOutward(s.positions, s.indices);
    expect(total).toBeGreaterThan(100);
    // the cap at the top faces up, so its triangles are edge-on to the axis test: allow for them
    expect(outward).toBeGreaterThanOrEqual(total - 64);
  });
});
