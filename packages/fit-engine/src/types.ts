/** Zones measured around the body. Chart values may be flat widths (x2) or girths, see `Basis`. */
export const GIRTH_ZONES = ['chest', 'waist', 'hip', 'thigh'] as const;
export type GirthZone = (typeof GIRTH_ZONES)[number];

/**
 * Zones measured in a straight line (cm). Chart values are always used as listed: `Basis` does not apply.
 * - shoulder: shoulder width, seam to seam on the garment / shoulder point to shoulder point on the body.
 * - sleeve:   sleeve length, shoulder seam to cuff / shoulder point to wrist bone. Long sleeves only, see
 *             `SizeChart.sleeveStyle`.
 * - length:   garment length (총장). Compared with a body measurement that depends on the category, see
 *             `LENGTH_BODY_KEY`.
 */
export const LINEAR_ZONES = ['shoulder', 'sleeve', 'length'] as const;
export type LinearZone = (typeof LINEAR_ZONES)[number];

/** Body/garment zones the engine can compare. */
export const ZONES = [...GIRTH_ZONES, ...LINEAR_ZONES] as const;
export type Zone = (typeof ZONES)[number];

export const isLinearZone = (zone: Zone): zone is LinearZone => (LINEAR_ZONES as readonly string[]).includes(zone);

/**
 * Measurements a body can supply (cm). Girths, plus straight-line lengths:
 * - shoulder:   shoulder width (어깨너비), shoulder point to shoulder point
 * - sleeve:     arm length (팔길이), shoulder point to wrist bone
 * - backLength: back neck point to natural waist (등길이)
 * - legLength:  natural waist to ankle bone, outside of the leg (허리-발목)
 */
export const BODY_KEYS = [...GIRTH_ZONES, 'shoulder', 'sleeve', 'backLength', 'legLength'] as const;
export type BodyKey = (typeof BODY_KEYS)[number];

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

/** Body measurements in cm. Any may be omitted; zones that need an omitted measurement are simply not evaluated. */
export type BodyMeasurements = Partial<Record<BodyKey, number>>;

export type SizeChartEntry = { label: string } & Partial<Record<Zone, number>>;

/** Sleeve type of the garment. The `sleeve` zone is compared for 'long' only; short sleeves are a style choice. */
export type SleeveStyle = 'short' | 'long';

export interface SizeChart {
  category: Category;
  stretch: Stretch;
  /** Default basis for every girth zone in `sizes`. Defaults to 'flat'. Linear zones are never doubled. */
  basis?: Basis;
  /** Per-zone override for girth zones, e.g. waist listed as girth while the rest is flat. */
  basisByZone?: Partial<Record<GirthZone, Basis>>;
  /** Required to be 'long' for the `sleeve` zone to be compared. */
  sleeveStyle?: SleeveStyle;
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
  /** 'girth' = measured around the body; 'linear' = straight-line length (shoulder, sleeve, length). */
  kind: 'girth' | 'linear';
  /** Which body measurement was compared (differs from `zone` for `length`: backLength / legLength). */
  bodyKey: BodyKey;
  /** Body measurement in cm. A girth for girth zones, a length for linear zones (name kept for API compatibility). */
  bodyGirth: number;
  /** Garment measurement in cm. A girth for girth zones, a length for linear zones. */
  garmentGirth: number;
  /** garmentGirth - bodyGirth, rounded to 0.1 cm. Negative = garment smaller/shorter than body. */
  ease: number;
  /**
   * Below the fit range = 'tight', above = 'loose'. For linear zones read these as narrow/short and wide/long
   * (the explanation text and the demo do).
   */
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
