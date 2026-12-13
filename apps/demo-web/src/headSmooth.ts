/**
 * A SMOOTH FACE (pure maths, no WebGL).
 *
 * The sculpted head has a nose, lips, brows, eye sockets and ears. A shop mannequin has none of them: its head is a
 * smooth egg. `smoothHeadRings` takes the features off the head's cross-sections and leaves its size and shape, so the
 * head keeps the cranium, the cheeks and the jaw, but nothing on it is a feature.
 *
 * Two passes, both low-pass filters, so no feature can survive however small:
 *
 * 1. Round each ring. A ring's 64 radii are a periodic curve; the oval of the head is in its first few harmonics
 *    (1 = off-centre, 2 = oval, 3-4 = a pointed chin or a squarish jaw) and the nose, the lips and the ears are in the
 *    higher ones. Keep the first FLAT_HARMONICS as they are, fade the next ones out, and drop the rest.
 * 2. Smooth up the head. Between rings, blur the radii and the centres with a Gaussian along the height, so the brows,
 *    the eye sockets and the line of the nose do not leave ripples from ring to ring. The ends (the chin where the head
 *    meets the neck, the crown) are left alone, so the head is not shortened and the crown stays a crown.
 *
 * The rings keep their heights, so everything that is placed by them (the head's size, the neck's join) is unchanged.
 */
import { COS, RADIAL, SIN } from './ringMath';

/** Harmonics kept as they are, and harmonics over which the rest fades out (the last one is dropped). */
const FLAT_HARMONICS = 3;
const FADE_HARMONICS = 4;
/** Sigma of the blur along the height, cm (template size), and the distance from either end over which it fades in. */
const HEIGHT_SIGMA = 1.0;
const END_FADE = 5;

interface HeadRing {
  y: number;
  cx: number;
  cz: number;
  r: number[];
}

/** Weight of harmonic n: 1 up to FLAT_HARMONICS, then a smooth fall to 0. */
function harmonicWeight(n: number): number {
  if (n <= FLAT_HARMONICS) return 1;
  if (n >= FLAT_HARMONICS + FADE_HARMONICS) return 0;
  return 0.5 * (1 + Math.cos((Math.PI * (n - FLAT_HARMONICS)) / FADE_HARMONICS));
}

/** One ring's radii with only the low harmonics of its outline. */
export function roundOff(r: readonly number[]): number[] {
  const out = new Array<number>(RADIAL).fill(0);
  let mean = 0;
  for (let k = 0; k < RADIAL; k++) mean += r[k]!;
  mean /= RADIAL;
  out.fill(mean);
  for (let n = 1; n < FLAT_HARMONICS + FADE_HARMONICS; n++) {
    const w = harmonicWeight(n);
    if (w === 0) continue;
    let a = 0;
    let b = 0;
    for (let k = 0; k < RADIAL; k++) {
      const phase = (n * k) % RADIAL;
      a += r[k]! * COS[phase]!;
      b += r[k]! * SIN[phase]!;
    }
    a = (2 * a) / RADIAL;
    b = (2 * b) / RADIAL;
    for (let k = 0; k < RADIAL; k++) {
      const phase = (n * k) % RADIAL;
      out[k]! += w * (a * COS[phase]! + b * SIN[phase]!);
    }
  }
  return out;
}

/** How far the face is pulled back at the chin, cm (template size), and the height above the chin where it is back to the sculpt's. */
const FACE_PULL = 1.5;
const FACE_PULL_RANGE = 11;

/**
 * The face pulled back, so it sticks out less in front of the skull and the neck: the front of each ring moves in by
 * up to `pull` cm at the chin and the jaw, less and less up the face, and not at all from the brow up. Round the front
 * only: the pull falls off smoothly to nothing 90 degrees away from it, so the sides, the back and the crown stay
 * exactly where they were. Rings keep their heights and centres.
 */
export function recedeFace<T extends HeadRing>(rings: readonly T[], pull: number = FACE_PULL): T[] {
  const chin = rings[0]!.y;
  return rings.map((ring): T => {
    const u = (ring.y - chin) / FACE_PULL_RANGE;
    if (u >= 1 || pull === 0) return ring;
    const up = Math.cos((Math.PI / 2) * Math.max(0, u)) ** 2; // 1 at the chin, 0 at the brow, smooth at both
    const r = ring.r.map((v, k) => {
      let away = Math.abs(((k - RADIAL / 4 + RADIAL * 1.5) % RADIAL) - RADIAL / 2); // samples from the front, 0..RADIAL / 2
      away = (away * 2 * Math.PI) / RADIAL; // radians
      const across = away < Math.PI / 2 ? Math.cos(away) ** 2 : 0;
      return Math.max(0.5 * v, v - pull * up * across);
    });
    return { ...ring, r } as T;
  });
}

/** The head's rings (sorted by height, chin first) with the features taken off. */
export function smoothHeadRings<T extends HeadRing>(rings: readonly T[]): T[] {
  const rounded = rings.map((ring) => ({ ...ring, r: roundOff(ring.r) }));
  const lo = rings[0]!.y;
  const hi = rings[rings.length - 1]!.y;

  return rounded.map((ring): T => {
    // no blur at the very ends, full blur in the middle
    const edge = Math.min(ring.y - lo, hi - ring.y);
    const u = Math.min(1, Math.max(0, edge / END_FADE));
    const sigma = HEIGHT_SIGMA * u * u * (3 - 2 * u);
    if (sigma < 0.05) return ring as unknown as T;

    const r = new Array<number>(RADIAL).fill(0);
    let cx = 0;
    let cz = 0;
    let weights = 0;
    for (const other of rounded) {
      const d = other.y - ring.y;
      if (Math.abs(d) > 3 * sigma) continue;
      const w = Math.exp(-(d * d) / (2 * sigma * sigma));
      weights += w;
      cx += w * other.cx;
      cz += w * other.cz;
      for (let k = 0; k < RADIAL; k++) r[k]! += w * other.r[k]!;
    }
    return { ...ring, cx: cx / weights, cz: cz / weights, r: r.map((v) => v / weights) } as unknown as T;
  });
}
