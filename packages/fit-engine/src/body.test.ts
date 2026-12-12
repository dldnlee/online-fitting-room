import { describe, expect, it } from 'vitest';
import { estimateBody, FitError } from './index';

describe('estimateBody (placeholder heuristic)', () => {
  it('returns the anchor figures for an average adult of each sex', () => {
    expect(estimateBody({ heightCm: 160, weightKg: 21.5 * 1.6 ** 2, sex: 'female' }).measurements).toEqual({
      chest: 85,
      waist: 70,
      hip: 92,
      thigh: 53,
    });
    expect(estimateBody({ heightCm: 173, weightKg: 23.5 * 1.73 ** 2, sex: 'male' }).measurements).toEqual({
      chest: 95,
      waist: 82,
      hip: 95,
      thigh: 54,
    });
  });

  it('defaults to "unspecified", which sits between female and male', () => {
    const input = { heightCm: 168, weightKg: 62 };
    const f = estimateBody({ ...input, sex: 'female' }).measurements;
    const m = estimateBody({ ...input, sex: 'male' }).measurements;
    const u = estimateBody(input).measurements;
    for (const z of ['chest', 'waist', 'hip', 'thigh'] as const) {
      expect(u[z]).toBeGreaterThanOrEqual(Math.min(f[z], m[z]) - 0.1);
      expect(u[z]).toBeLessThanOrEqual(Math.max(f[z], m[z]) + 0.1);
    }
  });

  it('grows with weight at fixed height, in every zone', () => {
    const light = estimateBody({ heightCm: 165, weightKg: 50, sex: 'female' }).measurements;
    const heavy = estimateBody({ heightCm: 165, weightKg: 75, sex: 'female' }).measurements;
    for (const z of ['chest', 'waist', 'hip', 'thigh'] as const) expect(heavy[z]).toBeGreaterThan(light[z]);
  });

  it('is monotonic in weight', () => {
    let prev = 0;
    for (let w = 40; w <= 120; w += 5) {
      const waist = estimateBody({ heightCm: 170, weightKg: w, sex: 'male' }).measurements.waist;
      expect(waist).toBeGreaterThanOrEqual(prev);
      prev = waist;
    }
  });

  it('stays within plausible human ranges at the extremes', () => {
    for (const [h, w] of [
      [100, 25],
      [230, 300],
      [150, 300],
      [230, 25],
    ] as const) {
      const m = estimateBody({ heightCm: h, weightKg: w }).measurements;
      expect(m.chest).toBeGreaterThanOrEqual(60);
      expect(m.chest).toBeLessThanOrEqual(160);
      expect(m.waist).toBeGreaterThanOrEqual(48);
      expect(m.thigh).toBeLessThanOrEqual(95);
    }
  });

  it('reports BMI and flags the model as placeholder', () => {
    const e = estimateBody({ heightCm: 170, weightKg: 65 });
    expect(e.bmi).toBe(22.5);
    expect(e.model.validated).toBe(false);
  });

  it.each([
    [{ heightCm: 99, weightKg: 60 }],
    [{ heightCm: 231, weightKg: 60 }],
    [{ heightCm: 170, weightKg: 24 }],
    [{ heightCm: 170, weightKg: 301 }],
    [{ heightCm: NaN, weightKg: 60 }],
    [{ heightCm: 170, weightKg: Infinity }],
  ])('rejects out-of-range input %j', (input) => {
    expect(() => estimateBody(input)).toThrowError(FitError);
    try {
      estimateBody(input);
    } catch (e) {
      expect((e as FitError).code).toBe('INVALID_ESTIMATE_INPUT');
    }
  });
});
