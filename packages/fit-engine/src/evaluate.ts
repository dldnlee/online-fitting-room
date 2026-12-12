import {
  EASE_RANGES,
  EASE_TABLE_VALIDATED,
  EASE_TABLE_VERSION,
  LOOSE_PENALTY_FACTOR,
  TIGHT_PENALTY_FACTOR,
  ZONE_WEIGHTS,
  bodyKeyFor,
  severeMarginFor,
} from './easeTable';
import { headline, sizeText } from './messages';
import {
  BODY_KEYS,
  FitError,
  ZONES,
  isLinearZone,
  type BodyKey,
  type BodyMeasurements,
  type EvaluateOptions,
  type FitResult,
  type FitStatus,
  type GirthZone,
  type Locale,
  type SizeChart,
  type SizeChartEntry,
  type SizeResult,
  type Verdict,
  type Zone,
  type ZoneResult,
} from './types';

type Range = readonly [min: number, max: number];

/** Girths (body, or a chart value after flat -> girth conversion) must fall in this range. */
const GIRTH_RANGE: Range = [20, 300];

/** Plausible range of each body measurement. Looser than the public API's own limits. */
const BODY_RANGE: Record<BodyKey, Range> = {
  chest: GIRTH_RANGE,
  waist: GIRTH_RANGE,
  hip: GIRTH_RANGE,
  thigh: GIRTH_RANGE,
  shoulder: [20, 80],
  sleeve: [20, 120],
  backLength: [20, 90],
  legLength: [40, 160],
};

/** Plausible range of a garment's linear measurement as listed on a chart. */
const GARMENT_LINEAR_RANGE = {
  shoulder: [10, 100],
  sleeve: [5, 130],
  length: [10, 220],
} as const satisfies Record<'shoulder' | 'sleeve' | 'length', Range>;

const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;

function assertInRange(
  value: unknown,
  what: string,
  code: 'INVALID_BODY' | 'INVALID_CHART',
  [min, max]: Range,
): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new FitError(code, `${what} must be a number between ${min} and ${max} (got ${String(value)})`);
  }
}

function validate(body: BodyMeasurements, chart: SizeChart): void {
  for (const key of BODY_KEYS) {
    const v = body[key];
    if (v !== undefined) assertInRange(v, `body.${key}`, 'INVALID_BODY', BODY_RANGE[key]);
  }
  if (!Array.isArray(chart.sizes) || chart.sizes.length === 0) {
    throw new FitError('INVALID_CHART', 'chart.sizes must contain at least one size');
  }
  const seen = new Set<string>();
  for (const size of chart.sizes) {
    if (typeof size.label !== 'string' || size.label.trim() === '') {
      throw new FitError('INVALID_CHART', 'every size needs a non-empty label');
    }
    if (seen.has(size.label)) {
      throw new FitError('INVALID_CHART', `duplicate size label "${size.label}"`);
    }
    seen.add(size.label);
    for (const zone of ZONES) {
      const v = size[zone];
      // Flat widths are well under the girth bounds, so only check finite/positive here;
      // the range is applied after conversion in garmentMeasure().
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) {
        throw new FitError('INVALID_CHART', `size "${size.label}".${zone} must be a positive number`);
      }
    }
  }
}

function basisFor(chart: SizeChart, zone: GirthZone): 'flat' | 'girth' {
  return chart.basisByZone?.[zone] ?? chart.basis ?? 'flat';
}

/** The garment's measurement for a zone in cm: a girth (flat widths doubled) or, for linear zones, as listed. */
function garmentMeasure(chart: SizeChart, size: SizeChartEntry, zone: Zone): number {
  const raw = size[zone] as number;
  if (isLinearZone(zone)) {
    assertInRange(raw, `size "${size.label}".${zone}`, 'INVALID_CHART', GARMENT_LINEAR_RANGE[zone]);
    return raw;
  }
  const girth = basisFor(chart, zone) === 'flat' ? raw * 2 : raw;
  assertInRange(girth, `size "${size.label}".${zone} (as girth)`, 'INVALID_CHART', GIRTH_RANGE);
  return girth;
}

function overallOf(zones: ZoneResult[]): Verdict | 'mixed' {
  const tight = zones.some((z) => z.verdict === 'tight');
  const loose = zones.some((z) => z.verdict === 'loose');
  if (tight && loose) return 'mixed';
  if (tight) return 'tight';
  if (loose) return 'loose';
  return 'fit';
}

/**
 * Zones that can be compared for this body + chart: the category defines a rule, the body has the matching
 * measurement, every size lists the zone, and (for sleeves) the garment is long-sleeved.
 */
export function comparableZones(body: BodyMeasurements, chart: SizeChart): Zone[] {
  const ranges = EASE_RANGES[chart.category]?.[chart.stretch];
  if (!ranges) {
    throw new FitError('INVALID_CHART', `unknown category/stretch: ${String(chart.category)}/${String(chart.stretch)}`);
  }
  return ZONES.filter((z) => {
    if (ranges[z] === undefined) return false;
    if (z === 'sleeve' && chart.sleeveStyle !== 'long') return false;
    const key = bodyKeyFor(chart.category, z);
    if (key === undefined || body[key] === undefined) return false;
    return chart.sizes.every((s) => s[z] !== undefined);
  });
}

function evaluateSize(
  body: BodyMeasurements,
  chart: SizeChart,
  size: SizeChartEntry,
  zones: Zone[],
  locale: Locale,
): SizeResult {
  const ranges = EASE_RANGES[chart.category][chart.stretch];
  const weights = ZONE_WEIGHTS[chart.category];

  let penalty = 0;
  let centering = 0;
  const results: ZoneResult[] = zones.map((zone) => {
    const range = ranges[zone]!;
    const weight = weights[zone] ?? 1;
    const bodyKey = bodyKeyFor(chart.category, zone)!;
    const bodyGirth = body[bodyKey]!;
    const garment = garmentMeasure(chart, size, zone);
    const ease = round1(garment - bodyGirth);

    let verdict: Verdict = 'fit';
    let deviation = 0;
    if (ease < range.min) {
      verdict = 'tight';
      deviation = round1(range.min - ease);
      penalty += weight * TIGHT_PENALTY_FACTOR * deviation;
    } else if (ease > range.max) {
      verdict = 'loose';
      deviation = round1(ease - range.max);
      penalty += weight * LOOSE_PENALTY_FACTOR * deviation;
    }
    centering += weight * Math.abs(ease - (range.min + range.max) / 2);

    return {
      zone,
      kind: isLinearZone(zone) ? 'linear' : 'girth',
      bodyKey,
      bodyGirth,
      garmentGirth: garment,
      ease,
      verdict,
      range: { ...range },
      deviation,
      severe: deviation > severeMarginFor(zone),
    };
  });

  return {
    label: size.label,
    zones: results,
    overall: overallOf(results),
    penalty: round2(penalty),
    centering: round2(centering),
    text: sizeText(size.label, results, locale),
  };
}

/**
 * Compare a body against every size in a chart and recommend one.
 *
 * Pure and deterministic; no I/O. Zones are only compared when the category defines a rule for them,
 * the body supplies the matching measurement, and *every* size in the chart lists them (otherwise sizes
 * would not be comparable with each other). See `comparableZones`.
 */
export function evaluateFit(body: BodyMeasurements, chart: SizeChart, options: EvaluateOptions = {}): FitResult {
  const locale = options.locale ?? 'ko';
  validate(body, chart);

  const zones = comparableZones(body, chart);
  if (zones.length === 0) {
    throw new FitError(
      'NO_COMPARABLE_ZONES',
      `No zone can be compared: ${chart.category}/${chart.stretch} needs body measurements that match zones listed for every size in the chart`,
    );
  }

  const sizes = chart.sizes.map((s) => evaluateSize(body, chart, s, zones, locale));

  const ranked = sizes
    .map((s, index) => ({ s, index }))
    .sort((a, b) => a.s.penalty - b.s.penalty || a.s.centering - b.s.centering || a.index - b.index)
    .map((x) => x.s);

  const best = ranked[0]!;
  const status: FitStatus = best.zones.some((z) => z.severe) ? 'poor' : best.penalty === 0 ? 'good' : 'compromise';

  return {
    recommended: status === 'poor' ? null : best.label,
    closest: best.label,
    status,
    ranking: ranked.map((s) => s.label),
    sizes,
    explanation: headline(best.label, status, best.zones, locale),
    easeTable: { version: EASE_TABLE_VERSION, validated: EASE_TABLE_VALIDATED },
  };
}
