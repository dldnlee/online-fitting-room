import { describe, expect, it } from 'vitest';
import { BODY_KEYS, estimateBody, FitError } from './index';

describe('estimateBody (placeholder heuristic)', () => {
  it('returns the anchor figures for an average adult of each sex', () => {
    expect(estimateBody({ heightCm: 160, weightKg: 21.5 * 1.6 ** 2, sex: 'female' }).measurements).toEqual({
      chest: 85,
      waist: 70,
      hip: 92,
      thigh: 53,
      shoulder: 38,
      sleeve: 52,
      backLength: 38,
      legLength: 93,
    });
    expect(estimateBody({ heightCm: 173, weightKg: 23.5 * 1.73 ** 2, sex: 'male' }).measurements).toEqual({
      chest: 95,
      waist: 82,
      hip: 95,
      thigh: 54,
      shoulder: 44,
      sleeve: 56,
      backLength: 42,
      legLength: 100,
    });
  });

  it('estimates every body measurement the engine can compare', () => {
    expect(Object.keys(estimateBody({ heightCm: 170, weightKg: 65 }).measurements).sort()).toEqual([...BODY_KEYS].sort());
  });

  it('defaults to "unspecified", which sits between female and male', () => {
    const input = { heightCm: 168, weightKg: 62 };
    const f = estimateBody({ ...input, sex: 'female' }).measurements;
    const m = estimateBody({ ...input, sex: 'male' }).measurements;
    const u = estimateBody(input).measurements;
    for (const z of BODY_KEYS) {
      expect(u[z]).toBeGreaterThanOrEqual(Math.min(f[z], m[z]) - 0.1);
      expect(u[z]).toBeLessThanOrEqual(Math.max(f[z], m[z]) + 0.1);
    }
  });

  it('lengths follow height, not weight', () => {
    const light = estimateBody({ heightCm: 170, weightKg: 50, sex: 'female' }).measurements;
    const heavy = estimateBody({ heightCm: 170, weightKg: 90, sex: 'female' }).measurements;
    for (const k of ['sleeve', 'backLength', 'legLength'] as const) expect(heavy[k]).toBe(light[k]);

    const short = estimateBody({ heightCm: 150, weightKg: 55, sex: 'female' }).measurements;
    const tall = estimateBody({ heightCm: 180, weightKg: 55, sex: 'female' }).measurements;
    for (const k of ['shoulder', 'sleeve', 'backLength', 'legLength'] as const) expect(tall[k]).toBeGreaterThan(short[k]);
  });

  it('leg length grows faster with height than back length does', () => {
    const a = estimateBody({ heightCm: 150, weightKg: 55, sex: 'male' }).measurements;
    const b = estimateBody({ heightCm: 190, weightKg: 55, sex: 'male' }).measurements;
    expect(b.legLength - a.legLength).toBeGreaterThan(b.backLength - a.backLength);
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
      expect(m.shoulder).toBeGreaterThanOrEqual(30);
      expect(m.shoulder).toBeLessThanOrEqual(60);
      expect(m.sleeve).toBeGreaterThanOrEqual(40);
      expect(m.sleeve).toBeLessThanOrEqual(85);
      expect(m.backLength).toBeGreaterThanOrEqual(30);
      expect(m.backLength).toBeLessThanOrEqual(55);
      expect(m.legLength).toBeGreaterThanOrEqual(65);
      expect(m.legLength).toBeLessThanOrEqual(130);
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
