import {
  EASE_RANGES,
  EASE_TABLE_VALIDATED,
  EASE_TABLE_VERSION,
  LOOSE_PENALTY_FACTOR,
  SEVERE_MARGIN_CM,
  TIGHT_PENALTY_FACTOR,
  ZONE_WEIGHTS,
} from './easeTable';
import { headline, sizeText } from './messages';
import {
  FitError,
  ZONES,
  type BodyMeasurements,
  type EvaluateOptions,
  type FitResult,
  type FitStatus,
  type Locale,
  type SizeChart,
  type SizeChartEntry,
  type SizeResult,
  type Verdict,
  type Zone,
  type ZoneResult,
} from './types';

const MIN_GIRTH_CM = 20;
const MAX_GIRTH_CM = 300;

const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;

function assertGirth(value: unknown, what: string, code: 'INVALID_BODY' | 'INVALID_CHART'): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_GIRTH_CM || value > MAX_GIRTH_CM) {
    throw new FitError(code, `${what} must be a number between ${MIN_GIRTH_CM} and ${MAX_GIRTH_CM} (got ${String(value)})`);
  }
}

function validate(body: BodyMeasurements, chart: SizeChart): void {
  for (const zone of ZONES) {
    const v = body[zone];
    if (v !== undefined) assertGirth(v, `body.${zone}`, 'INVALID_BODY');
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
      // the girth bounds are applied after conversion in garmentGirth().
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) {
        throw new FitError('INVALID_CHART', `size "${size.label}".${zone} must be a positive number`);
      }
    }
  }
}

function basisFor(chart: SizeChart, zone: Zone): 'flat' | 'girth' {
  return chart.basisByZone?.[zone] ?? chart.basis ?? 'flat';
}

function garmentGirth(chart: SizeChart, size: SizeChartEntry, zone: Zone): number {
  const raw = size[zone] as number;
  const girth = basisFor(chart, zone) === 'flat' ? raw * 2 : raw;
  assertGirth(girth, `size "${size.label}".${zone} (as girth)`, 'INVALID_CHART');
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

/** Zones that can be compared for this body + chart: the category defines a rule, the body has it, every size has it. */
export function comparableZones(body: BodyMeasurements, chart: SizeChart): Zone[] {
  const ranges = EASE_RANGES[chart.category]?.[chart.stretch];
  if (!ranges) {
    throw new FitError('INVALID_CHART', `unknown category/stretch: ${String(chart.category)}/${String(chart.stretch)}`);
  }
  return ZONES.filter(
    (z) => ranges[z] !== undefined && body[z] !== undefined && chart.sizes.every((s) => s[z] !== undefined),
  );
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
    const bodyGirth = body[zone]!;
    const garment = garmentGirth(chart, size, zone);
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
      bodyGirth,
      garmentGirth: garment,
      ease,
      verdict,
      range: { ...range },
      deviation,
      severe: deviation > SEVERE_MARGIN_CM,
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
 * the body supplies a value, and *every* size in the chart lists them (otherwise sizes would not be
 * comparable with each other).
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
