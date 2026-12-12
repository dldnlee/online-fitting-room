import { FitError, type BodyMeasurements, type Zone } from './types';

/**
 * HEIGHT/WEIGHT -> BODY GIRTH ESTIMATOR — PLACEHOLDER, NOT VALIDATED.
 *
 * A rough linear heuristic around approximate adult-average figures, so the demo can seed the
 * sliders from height and weight. It is NOT fitted to any dataset. The business plan names
 * 사이즈코리아 (national body-size survey) data as the intended source, but its usage terms have
 * not been checked yet (부록 A-8 / E-3), so no such data is used here.
 *
 * Replace `estimateBody` with a model fitted on licensed data before making accuracy claims.
 */
export const BODY_MODEL_VERSION = 'placeholder-0.1';
export const BODY_MODEL_VALIDATED = false;

export type Sex = 'female' | 'male' | 'unspecified';

export interface EstimateInput {
  heightCm: number;
  weightKg: number;
  sex?: Sex;
}

export interface BodyEstimate {
  measurements: Required<BodyMeasurements>;
  bmi: number;
  model: { version: string; validated: boolean };
}

interface Anchor {
  height: number;
  bmi: number;
  base: Record<Zone, number>;
}

// Rough anchors (cm) for an average adult of each sex.
const ANCHORS: Record<'female' | 'male', Anchor> = {
  female: { height: 160, bmi: 21.5, base: { chest: 85, waist: 70, hip: 92, thigh: 53 } },
  male: { height: 173, bmi: 23.5, base: { chest: 95, waist: 82, hip: 95, thigh: 54 } },
};

// cm of girth per +1 BMI, and per +1 cm of height above the anchor.
const PER_BMI: Record<Zone, number> = { chest: 1.8, waist: 2.6, hip: 1.8, thigh: 1.3 };
const PER_CM_HEIGHT: Record<Zone, number> = { chest: 0.2, waist: 0.1, hip: 0.15, thigh: 0.12 };

const CLAMP: Record<Zone, [number, number]> = {
  chest: [60, 160],
  waist: [48, 150],
  hip: [70, 160],
  thigh: [38, 95],
};

const round1 = (n: number): number => Math.round(n * 10) / 10;

function estimateFor(anchor: Anchor, heightCm: number, bmi: number): Record<Zone, number> {
  const out = {} as Record<Zone, number>;
  for (const zone of Object.keys(anchor.base) as Zone[]) {
    const raw =
      anchor.base[zone] + PER_BMI[zone] * (bmi - anchor.bmi) + PER_CM_HEIGHT[zone] * (heightCm - anchor.height);
    const [lo, hi] = CLAMP[zone];
    out[zone] = round1(Math.min(hi, Math.max(lo, raw)));
  }
  return out;
}

export function estimateBody(input: EstimateInput): BodyEstimate {
  const { heightCm, weightKg } = input;
  const sex = input.sex ?? 'unspecified';
  if (!Number.isFinite(heightCm) || heightCm < 100 || heightCm > 230) {
    throw new FitError('INVALID_ESTIMATE_INPUT', `heightCm must be between 100 and 230 (got ${String(heightCm)})`);
  }
  if (!Number.isFinite(weightKg) || weightKg < 25 || weightKg > 300) {
    throw new FitError('INVALID_ESTIMATE_INPUT', `weightKg must be between 25 and 300 (got ${String(weightKg)})`);
  }

  const bmi = weightKg / (heightCm / 100) ** 2;
  let measurements: Record<Zone, number>;
  if (sex === 'unspecified') {
    const f = estimateFor(ANCHORS.female, heightCm, bmi);
    const m = estimateFor(ANCHORS.male, heightCm, bmi);
    measurements = {
      chest: round1((f.chest + m.chest) / 2),
      waist: round1((f.waist + m.waist) / 2),
      hip: round1((f.hip + m.hip) / 2),
      thigh: round1((f.thigh + m.thigh) / 2),
    };
  } else {
    measurements = estimateFor(ANCHORS[sex], heightCm, bmi);
  }

  return {
    measurements,
    bmi: round1(bmi),
    model: { version: BODY_MODEL_VERSION, validated: BODY_MODEL_VALIDATED },
  };
}
