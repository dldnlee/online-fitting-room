export * from './types';
export { evaluateFit, comparableZones } from './evaluate';
export {
  EASE_RANGES,
  EASE_TABLE_VERSION,
  EASE_TABLE_VALIDATED,
  ZONE_WEIGHTS,
  SEVERE_MARGIN_CM,
  SEVERE_MARGIN_BY_ZONE,
  severeMarginFor,
  LENGTH_BODY_KEY,
  bodyKeyFor,
  TIGHT_PENALTY_FACTOR,
  LOOSE_PENALTY_FACTOR,
} from './easeTable';
export type { EaseRanges } from './easeTable';
export { estimateBody, BODY_MODEL_VERSION, BODY_MODEL_VALIDATED } from './body';
export type { Sex, EstimateInput, BodyEstimate } from './body';
export { SAMPLE_PRODUCTS } from './samples';
export type { SampleProduct } from './samples';
