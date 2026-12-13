/**
 * Softens the spot where the sculpted torso's two halves meet.
 *
 * The torso was sliced from the sculpt in two goes that meet at the armpit: below it every centimetre, above it at a
 * much finer pitch, and there the outline's slope breaks (the sides grow outwards by about 0.5 cm per cm of height
 * just under the armpit and by hardly anything just above it). Lit from above, that break is a line round the whole
 * chest, on the back and the sides as well as the front. This blends the rings around it into each other, over a few
 * centimetres, so the outline bends gently instead of breaking.
 */

interface SlicedRing {
  y: number;
  r: number[];
}

/** Half the height of the band that is blended, cm, and the width of the Gaussian that does it. */
const JOIN_HALF = 3;
const JOIN_SIGMA = 1.1;
/** A join: the ring spacing drops from at least this to at most the next one, cm. */
const COARSE = 0.9;
const FINE = 0.2;

/**
 * The heights where a coarse run of rings (about 1 cm apart) turns into a fine one (0.2 cm or less) between `from` and
 * `to`: the join(s) of the two slicings.
 */
export function findJoins(rings: readonly SlicedRing[], from: number, to: number): number[] {
  const joins: number[] = [];
  for (let i = 1; i < rings.length - 1; i++) {
    const y = rings[i]!.y;
    if (y <= from || y >= to) continue;
    if (y - rings[i - 1]!.y >= COARSE && rings[i + 1]!.y - y <= FINE) joins.push(y);
  }
  return joins;
}

/**
 * The rings with their radii blended along the height around `y0`: each ring's outline moves towards the Gaussian-weighted
 * mean of its neighbours' (weighted by the height each represents, so that a fine run does not outweigh a coarse one),
 * fully at y0 and not at all JOIN_HALF cm away from it. Everything but the radii is kept.
 */
export function smoothJoin<T extends SlicedRing>(rings: readonly T[], y0: number, half: number = JOIN_HALF, sigma: number = JOIN_SIGMA): T[] {
  const share = rings.map((ring, j) => {
    const below = rings[Math.max(0, j - 1)]!.y;
    const above = rings[Math.min(rings.length - 1, j + 1)]!.y;
    return Math.max(1e-3, (above - below) / 2);
  });
  return rings.map((ring, i) => {
    const away = Math.abs(ring.y - y0);
    if (away >= half) return ring;
    const u = 1 - away / half;
    const fade = u * u * (3 - 2 * u);
    const mean = new Array<number>(ring.r.length).fill(0);
    let total = 0;
    for (let j = 0; j < rings.length; j++) {
      const d = rings[j]!.y - ring.y;
      if (Math.abs(d) > 3 * sigma) continue;
      const w = Math.exp(-(d * d) / (2 * sigma * sigma)) * share[j]!;
      total += w;
      for (let k = 0; k < mean.length; k++) mean[k]! += w * rings[j]!.r[k]!;
    }
    return { ...ring, r: ring.r.map((v, k) => v + fade * (mean[k]! / total - v)) };
  });
}

/** The finest spacing kept between the rings of the chest, cm: the sculpt's fine slicing above the armpit is thinned to it. */
const MIN_GAP = 0.8;

/**
 * The rings without those between `from` and `to` (exclusive) that lie within `gap` cm of the ring kept before them. The
 * rings at `from` and `to` and outside them stay. Neighbouring rings 0.1-0.3 cm apart make slivers of triangles 5-10
 * times wider than tall, whose lighting shows as a faint band where they meet the coarser rings (the chest's fine
 * slicing needs no such detail: its outline is smooth).
 */
export function thinRings<T extends SlicedRing>(rings: readonly T[], from: number, to: number, gap: number = MIN_GAP): T[] {
  const out: T[] = [];
  for (const ring of rings) {
    const inside = ring.y > from && ring.y < to;
    if (inside && out.length > 0 && ring.y - out[out.length - 1]!.y < gap) continue;
    out.push(ring);
  }
  return out;
}

/**
 * The torso rings with the join(s) between `from` and `to` (the chest and the shoulder) softened, and the fine rings
 * between them thinned out.
 */
export function smoothTorsoJoins<T extends SlicedRing>(rings: readonly T[], from: number, to: number): T[] {
  let out = [...rings];
  for (const y of findJoins(rings, from, to)) out = smoothJoin(out, y);
  return thinRings(out, from, to);
}
