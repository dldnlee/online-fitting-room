/**
 * Ring maths shared by the body model and its regional morphs (no dependencies, so either can import it).
 *
 * A ring is the outline of the body at one height: RADIAL radii from a centre point, at equal angles starting at
 * +x and turning towards +z (the front), so index RADIAL / 4 points straight to the front.
 */
export const RADIAL = 64;
export const COS = Float64Array.from({ length: RADIAL }, (_, k) => Math.cos((2 * Math.PI * k) / RADIAL));
export const SIN = Float64Array.from({ length: RADIAL }, (_, k) => Math.sin((2 * Math.PI * k) / RADIAL));

/** Perimeter of the ring's polygon, cm: the quantity the girth sliders set. */
export function ringPerimeter(r: ArrayLike<number>): number {
  let sum = 0;
  for (let k = 0; k < RADIAL; k++) {
    const k2 = (k + 1) % RADIAL;
    sum += Math.hypot(r[k]! * COS[k]! - r[k2]! * COS[k2]!, r[k]! * SIN[k]! - r[k2]! * SIN[k2]!);
  }
  return sum;
}

/** Distance between the ring's extreme points in x, cm. */
export function ringWidth(r: ArrayLike<number>): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < RADIAL; k++) {
    const x = r[k]! * COS[k]!;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return hi - lo;
}

/** Outline radius at a given angle (radians, 0 = +x, pi/2 = front), by linear interpolation between samples. */
export function ringRadiusAt(r: ArrayLike<number>, angle: number): number {
  const turns = ((angle / (2 * Math.PI)) % 1 + 1) % 1;
  const f = turns * RADIAL;
  const k = Math.floor(f);
  const a = r[k % RADIAL]!;
  const b = r[(k + 1) % RADIAL]!;
  return a + (b - a) * (f - k);
}
