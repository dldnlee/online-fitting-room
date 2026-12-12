import type { Category, EaseRange, Stretch, Zone } from './types';

/**
 * EASE TABLE — PLACEHOLDER VALUES, NOT VALIDATED.
 *
 * "Ease" = garment girth - body girth (cm). The ranges below are rough textbook-style
 * wearing-ease figures chosen so the engine behaves plausibly in demos. They have NOT been
 * reviewed by a pattern maker (패턴사). Per the business plan (부록 E-3), the real table must
 * come from a pattern-maker consultation and be checked against ~100 test cases before any
 * claim about accuracy is made to a customer.
 *
 * To replace: edit this file (or build an EaseTable at runtime), set `validated: true`,
 * and bump `version`.
 */
export const EASE_TABLE_VERSION = 'placeholder-0.1';
export const EASE_TABLE_VALIDATED = false;

/** A zone is only evaluated if the category defines a range for it AND both body and chart supply it. */
export type EaseRanges = Record<Category, Record<Stretch, Partial<Record<Zone, EaseRange>>>>;

export const EASE_RANGES: EaseRanges = {
  top: {
    none: { chest: { min: 6, max: 14 }, waist: { min: 6, max: 16 }, hip: { min: 6, max: 16 } },
    low: { chest: { min: 2, max: 10 }, waist: { min: 2, max: 12 }, hip: { min: 2, max: 12 } },
    high: { chest: { min: -4, max: 6 }, waist: { min: -4, max: 8 }, hip: { min: -4, max: 8 } },
  },
  bottom: {
    none: { waist: { min: 0, max: 4 }, hip: { min: 4, max: 10 }, thigh: { min: 6, max: 14 } },
    low: { waist: { min: -2, max: 3 }, hip: { min: 2, max: 8 }, thigh: { min: 3, max: 11 } },
    high: { waist: { min: -6, max: 2 }, hip: { min: -2, max: 6 }, thigh: { min: -2, max: 7 } },
  },
  dress: {
    none: { chest: { min: 4, max: 12 }, waist: { min: 4, max: 14 }, hip: { min: 4, max: 14 } },
    low: { chest: { min: 0, max: 8 }, waist: { min: 0, max: 10 }, hip: { min: 0, max: 10 } },
    high: { chest: { min: -4, max: 5 }, waist: { min: -4, max: 6 }, hip: { min: -4, max: 6 } },
  },
};

/** How much each zone matters when choosing between sizes (per category). */
export const ZONE_WEIGHTS: Record<Category, Partial<Record<Zone, number>>> = {
  top: { chest: 1, waist: 0.4, hip: 0.3 },
  bottom: { waist: 1, hip: 1, thigh: 0.8 },
  dress: { chest: 1, waist: 0.8, hip: 0.8 },
};

/** Too-tight is a more common return reason than too-loose, so it is penalised harder. */
export const TIGHT_PENALTY_FACTOR = 1.5;
export const LOOSE_PENALTY_FACTOR = 1.0;

/** A zone more than this many cm outside its fit range is "severe": the size is not recommended. */
export const SEVERE_MARGIN_CM = 4;
