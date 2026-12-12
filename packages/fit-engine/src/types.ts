/** Body/garment zones the engine can compare. All body values are girths in cm. */
export const ZONES = ['chest', 'waist', 'hip', 'thigh'] as const;
export type Zone = (typeof ZONES)[number];

export const CATEGORIES = ['top', 'bottom', 'dress'] as const;
export type Category = (typeof CATEGORIES)[number];

/** How much the fabric stretches. Stretchy garments tolerate (or need) less ease. */
export const STRETCHES = ['none', 'low', 'high'] as const;
export type Stretch = (typeof STRETCHES)[number];

/**
 * 'flat'  = 단면: width measured with the garment laid flat (girth = 2 x value). Most KR size charts.
 * 'girth' = 둘레: full circumference as listed.
 */
export const BASES = ['flat', 'girth'] as const;
export type Basis = (typeof BASES)[number];

export type Verdict = 'tight' | 'fit' | 'loose';
export type Locale = 'ko' | 'en';

/** Body girths in cm. Any zone may be omitted; omitted zones are simply not evaluated. */
export type BodyMeasurements = Partial<Record<Zone, number>>;

export type SizeChartEntry = { label: string } & Partial<Record<Zone, number>>;

export interface SizeChart {
  category: Category;
  stretch: Stretch;
  /** Default basis for every zone in `sizes`. Defaults to 'flat'. */
  basis?: Basis;
  /** Per-zone override, e.g. waist listed as girth while the rest is flat. */
  basisByZone?: Partial<Record<Zone, Basis>>;
  /** In chart order, smallest to largest. Order is used as a final tie-break. */
  sizes: SizeChartEntry[];
}

export interface EaseRange {
  /** Lowest ease (cm) that still reads as "fit". Below this = tight. */
  min: number;
  /** Highest ease (cm) that still reads as "fit". Above this = loose. */
  max: number;
}

export interface ZoneResult {
  zone: Zone;
  bodyGirth: number;
  garmentGirth: number;
  /** garmentGirth - bodyGirth, rounded to 0.1 cm. Negative = garment smaller than body. */
  ease: number;
  verdict: Verdict;
  /** The fit range used for this zone (from the ease table). */
  range: EaseRange;
  /** cm outside the fit range (0 when verdict is 'fit'). */
  deviation: number;
  /** True if the deviation is beyond the severe margin: a size like this should not be recommended. */
  severe: boolean;
}

export interface SizeResult {
  label: string;
  zones: ZoneResult[];
  /** 'mixed' = some zones tight and some loose. */
  overall: Verdict | 'mixed';
  /** Weighted penalty (lower is better). 0 means every zone is inside its fit range. */
  penalty: number;
  /** Weighted distance of every zone from the middle of its fit range (tie-breaker). */
  centering: number;
  /** One-line explanation in the requested locale. */
  text: string;
}

export type FitStatus = 'good' | 'compromise' | 'poor';

export interface FitResult {
  /** Best size, or null when no size fits acceptably (status 'poor'). */
  recommended: string | null;
  /** Best available size even when it is not acceptable. Always set. */
  closest: string;
  /**
   * good       = best size has every zone inside its fit range
   * compromise = best size has mildly tight/loose zones
   * poor       = best size still has a severe mismatch; do not recommend
   */
  status: FitStatus;
  /** Size labels from best to worst. */
  ranking: string[];
  /** Sizes in chart order with full per-zone detail. */
  sizes: SizeResult[];
  /** Headline explanation for the recommended (or closest) size. */
  explanation: string;
  /** Identifies the ease table used, so callers can tell placeholder data from validated data. */
  easeTable: { version: string; validated: boolean };
}

export interface EvaluateOptions {
  locale?: Locale;
}

export type FitErrorCode =
  | 'INVALID_BODY'
  | 'INVALID_CHART'
  | 'NO_COMPARABLE_ZONES'
  | 'INVALID_ESTIMATE_INPUT';

export class FitError extends Error {
  readonly code: FitErrorCode;
  constructor(code: FitErrorCode, message: string) {
    super(message);
    this.name = 'FitError';
    this.code = code;
  }
}
