import type { BodyKey, Category, EaseRange, Stretch, Zone } from './types';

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
export const EASE_TABLE_VERSION = 'placeholder-0.2'; // 0.2: added shoulder, sleeve, length
export const EASE_TABLE_VALIDATED = false;

/** A zone is only evaluated if the category defines a range for it AND both body and chart supply it. */
export type EaseRanges = Record<Category, Record<Stretch, Partial<Record<Zone, EaseRange>>>>;

/**
 * Linear zones (shoulder, sleeve, length) compare garment length with a body length, both in cm:
 * - shoulder: seam-to-seam width minus shoulder width. ~0 = seams sit on the shoulder points; above the range
 *             reads as a drop-shoulder / oversized cut.
 * - sleeve:   shoulder seam to cuff minus arm length. Long sleeves only (`SizeChart.sleeveStyle`).
 * - length:   garment length minus the body reference from `LENGTH_BODY_KEY`. Length is partly a style choice
 *             (cropped vs long), so it weighs little and tolerates a lot. Dresses have no length rule: their
 *             length is a style, not a fit.
 */
export const EASE_RANGES: EaseRanges = {
  top: {
    none: {
      chest: { min: 6, max: 14 },
      waist: { min: 6, max: 16 },
      hip: { min: 6, max: 16 },
      shoulder: { min: -1, max: 3 },
      sleeve: { min: -3, max: 3 },
      length: { min: 20, max: 32 },
    },
    low: {
      chest: { min: 2, max: 10 },
      waist: { min: 2, max: 12 },
      hip: { min: 2, max: 12 },
      shoulder: { min: -1, max: 3 },
      sleeve: { min: -3, max: 3 },
      length: { min: 20, max: 32 },
    },
    high: {
      chest: { min: -4, max: 6 },
      waist: { min: -4, max: 8 },
      hip: { min: -4, max: 8 },
      shoulder: { min: -2, max: 2 },
      sleeve: { min: -5, max: 2 },
      length: { min: 18, max: 30 },
    },
  },
  bottom: {
    none: {
      waist: { min: 0, max: 4 },
      hip: { min: 4, max: 10 },
      thigh: { min: 6, max: 14 },
      length: { min: -4, max: 6 },
    },
    low: {
      waist: { min: -2, max: 3 },
      hip: { min: 2, max: 8 },
      thigh: { min: 3, max: 11 },
      length: { min: -4, max: 6 },
    },
    high: {
      waist: { min: -6, max: 2 },
      hip: { min: -2, max: 6 },
      thigh: { min: -2, max: 7 },
      length: { min: -6, max: 4 },
    },
  },
  dress: {
    none: {
      chest: { min: 4, max: 12 },
      waist: { min: 4, max: 14 },
      hip: { min: 4, max: 14 },
      shoulder: { min: -1, max: 3 },
      sleeve: { min: -3, max: 3 },
    },
    low: {
      chest: { min: 0, max: 8 },
      waist: { min: 0, max: 10 },
      hip: { min: 0, max: 10 },
      shoulder: { min: -1, max: 3 },
      sleeve: { min: -3, max: 3 },
    },
    high: {
      chest: { min: -4, max: 5 },
      waist: { min: -4, max: 6 },
      hip: { min: -4, max: 6 },
      shoulder: { min: -2, max: 2 },
      sleeve: { min: -5, max: 2 },
    },
  },
};

/**
 * Which body measurement a chart's `length` is compared with, per category.
 * Tops: back length (등길이). Bottoms: waist to ankle (허리-발목), against the garment's overall length (총장).
 * A category without an entry has no length rule.
 */
export const LENGTH_BODY_KEY: Partial<Record<Category, BodyKey>> = {
  top: 'backLength',
  bottom: 'legLength',
};

/** The body measurement a zone is compared with: the zone's own measurement, except for `length`. */
export function bodyKeyFor(category: Category, zone: Zone): BodyKey | undefined {
  return zone === 'length' ? LENGTH_BODY_KEY[category] : zone;
}

/** How much each zone matters when choosing between sizes (per category). */
export const ZONE_WEIGHTS: Record<Category, Partial<Record<Zone, number>>> = {
  top: { chest: 1, waist: 0.4, hip: 0.3, shoulder: 0.8, sleeve: 0.5, length: 0.3 },
  bottom: { waist: 1, hip: 1, thigh: 0.8, length: 0.3 },
  dress: { chest: 1, waist: 0.8, hip: 0.8, shoulder: 0.6, sleeve: 0.4 },
};

/** Too-tight is a more common return reason than too-loose, so it is penalised harder. */
export const TIGHT_PENALTY_FACTOR = 1.5;
export const LOOSE_PENALTY_FACTOR = 1.0;

/** A zone more than this many cm outside its fit range is "severe": the size is not recommended. */
export const SEVERE_MARGIN_CM = 4;

/** Per-zone override of SEVERE_MARGIN_CM. Sleeve and especially length are looser because they are partly style. */
export const SEVERE_MARGIN_BY_ZONE: Partial<Record<Zone, number>> = {
  sleeve: 6,
  length: 12,
};

export const severeMarginFor = (zone: Zone): number => SEVERE_MARGIN_BY_ZONE[zone] ?? SEVERE_MARGIN_CM;
