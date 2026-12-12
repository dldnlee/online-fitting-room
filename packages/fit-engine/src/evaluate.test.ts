import { describe, expect, it } from 'vitest';
import { evaluateFit, FitError, SAMPLE_PRODUCTS, type SizeChart } from './index';

const topChart: SizeChart = {
  category: 'top',
  stretch: 'none',
  basis: 'flat',
  sizes: [
    { label: 'S', chest: 49 }, // girth 98
    { label: 'M', chest: 52 }, // 104
    { label: 'L', chest: 55 }, // 110
    { label: 'XL', chest: 58 }, // 116
  ],
};
// top / none / chest fit range = +6 .. +14 cm

const bottomChart: SizeChart = {
  category: 'bottom',
  stretch: 'none',
  basis: 'flat',
  sizes: [
    { label: 'S', waist: 36, hip: 49, thigh: 31 }, // 72 / 98 / 62
    { label: 'M', waist: 38, hip: 51, thigh: 32.5 }, // 76 / 102 / 65
    { label: 'L', waist: 40, hip: 53, thigh: 34 }, // 80 / 106 / 68
    { label: 'XL', waist: 42, hip: 55, thigh: 35.5 }, // 84 / 110 / 71
  ],
};
// bottom / none: waist 0..4, hip 4..10, thigh 6..14

const dressChart: SizeChart = {
  category: 'dress',
  stretch: 'high',
  basis: 'flat',
  sizes: [
    { label: 'S', chest: 44, waist: 38, hip: 46 },
    { label: 'M', chest: 46, waist: 40, hip: 48 },
    { label: 'L', chest: 48, waist: 42, hip: 50 },
    { label: 'XL', chest: 50, waist: 44, hip: 52 },
  ],
};

const size = (r: ReturnType<typeof evaluateFit>, label: string) => r.sizes.find((s) => s.label === label)!;

describe('flat -> girth conversion and ease', () => {
  it('doubles flat widths', () => {
    const r = evaluateFit({ chest: 96 }, topChart);
    expect(size(r, 'M').zones[0]).toMatchObject({ garmentGirth: 104, bodyGirth: 96, ease: 8 });
  });

  it('uses girth values as-is when basis is girth', () => {
    const girthChart: SizeChart = {
      ...topChart,
      basis: 'girth',
      sizes: [{ label: 'S', chest: 98 }, { label: 'M', chest: 104 }, { label: 'L', chest: 110 }],
    };
    const r = evaluateFit({ chest: 96 }, girthChart);
    expect(size(r, 'M').zones[0]!.garmentGirth).toBe(104);
    expect(r.recommended).toBe('M');
  });

  it('applies basisByZone overrides (waist as girth, others flat)', () => {
    const chart: SizeChart = {
      category: 'bottom',
      stretch: 'none',
      basis: 'flat',
      basisByZone: { waist: 'girth' },
      sizes: [{ label: 'M', waist: 76, hip: 51, thigh: 32.5 }],
    };
    const r = evaluateFit({ waist: 74, hip: 98, thigh: 56 }, chart);
    const zones = Object.fromEntries(size(r, 'M').zones.map((z) => [z.zone, z.garmentGirth]));
    expect(zones).toEqual({ waist: 76, hip: 102, thigh: 65 });
  });

  it('rounds ease to 0.1 cm', () => {
    const r = evaluateFit({ chest: 95.46 }, topChart);
    expect(size(r, 'M').zones[0]!.ease).toBe(8.5);
  });
});

describe('verdicts (top, non-stretch, chest fit range +6..+14)', () => {
  const cases: Array<[chest: number, label: string, ease: number, verdict: string]> = [
    [96, 'S', 2, 'tight'],
    [96, 'M', 8, 'fit'],
    [96, 'XL', 20, 'loose'],
    [98, 'S', 0, 'tight'],
    [104, 'S', -6, 'tight'],
    // inclusive boundaries
    [92, 'S', 6, 'fit'], // ease == min
    [90, 'M', 14, 'fit'], // ease == max
    [90, 'L', 20, 'loose'],
    [98.1, 'M', 5.9, 'tight'], // just under min
    [89.9, 'M', 14.1, 'loose'], // just over max
  ];
  it.each(cases)('chest %s -> %s ease %s is %s', (chest, label, ease, verdict) => {
    const z = size(evaluateFit({ chest }, topChart), label).zones[0]!;
    expect(z.ease).toBe(ease);
    expect(z.verdict).toBe(verdict);
  });

  it('reports deviation outside the range and flags severe (> 4 cm) mismatches', () => {
    const r = evaluateFit({ chest: 96 }, topChart);
    expect(size(r, 'S').zones[0]).toMatchObject({ verdict: 'tight', deviation: 4, severe: false });
    expect(size(r, 'XL').zones[0]).toMatchObject({ verdict: 'loose', deviation: 6, severe: true });
    expect(size(r, 'M').zones[0]).toMatchObject({ verdict: 'fit', deviation: 0, severe: false });
  });
});

describe('size recommendation', () => {
  const cases: Array<[chest: number, expected: string | null, status: string]> = [
    [96, 'M', 'good'],
    [100, 'L', 'good'],
    [110, 'XL', 'good'],
    [92, 'M', 'good'], // S and M both fit; M is closer to the middle of the range
    [90, 'S', 'good'], // S and M both fit; S is closer to the middle
    [120, null, 'poor'], // bigger than the largest size can cover
    [70, null, 'poor'], // smaller than the smallest size can cover
  ];
  it.each(cases)('chest %s -> %s (%s)', (chest, expected, status) => {
    const r = evaluateFit({ chest }, topChart);
    expect(r.recommended).toBe(expected);
    expect(r.status).toBe(status);
  });

  it('still reports the closest size when nothing fits', () => {
    expect(evaluateFit({ chest: 120 }, topChart).closest).toBe('XL');
    expect(evaluateFit({ chest: 70 }, topChart).closest).toBe('S');
  });

  it("'compromise' when the best size is mildly off but not severe", () => {
    // Chart without XL so nothing fits chest 106 perfectly.
    const narrow: SizeChart = { ...topChart, sizes: [{ label: 'M', chest: 52 }, { label: 'L', chest: 55 }] };
    const r = evaluateFit({ chest: 106 }, narrow); // M: ease -2 (dev 8, severe); L: ease 4 (dev 2, mild)
    expect(r.recommended).toBe('L');
    expect(r.status).toBe('compromise');
    expect(size(r, 'L').overall).toBe('tight');
  });

  it('ranking is best-to-worst and starts with the recommended size', () => {
    const r = evaluateFit({ chest: 100 }, topChart);
    expect(r.ranking[0]).toBe('L');
    expect(r.ranking).toHaveLength(4);
    const penalties = r.ranking.map((l) => size(r, l).penalty);
    expect([...penalties].sort((a, b) => a - b)).toEqual(penalties);
  });

  it('penalty is 0 exactly when every zone is fit', () => {
    for (const chest of [80, 90, 96, 100, 110, 118]) {
      for (const s of evaluateFit({ chest }, topChart).sizes) {
        expect(s.penalty === 0).toBe(s.zones.every((z) => z.verdict === 'fit'));
      }
    }
  });

  it('weights tight more heavily than loose', () => {
    // chest 100: M ease 4  -> tight by 2 cm  -> 1.5 x 2 = 3
    //            XL ease 16 -> loose by 2 cm -> 1.0 x 2 = 2
    const r = evaluateFit({ chest: 100 }, topChart);
    expect(size(r, 'M').penalty).toBe(3);
    expect(size(r, 'XL').penalty).toBe(2);
  });

  it('is monotonic: a bigger body never gets a smaller recommendation (single-zone chart)', () => {
    let last = -1;
    for (let chest = 78; chest <= 112; chest += 0.5) {
      const r = evaluateFit({ chest }, topChart);
      const idx = topChart.sizes.findIndex((s) => s.label === r.closest);
      expect(idx).toBeGreaterThanOrEqual(last);
      last = idx;
    }
  });

  it('is monotonic for a multi-zone chart when the whole body scales up', () => {
    let last = -1;
    for (let t = 0; t <= 30; t += 0.5) {
      const r = evaluateFit({ waist: 66 + t, hip: 90 + t, thigh: 50 + t * 0.5 }, bottomChart);
      const idx = bottomChart.sizes.findIndex((s) => s.label === r.closest);
      expect(idx).toBeGreaterThanOrEqual(last);
      last = idx;
    }
  });
});

describe('multi-zone charts', () => {
  it('bottom: body that fits M in every zone', () => {
    const r = evaluateFit({ waist: 74, hip: 98, thigh: 56 }, bottomChart);
    expect(r.recommended).toBe('M');
    expect(size(r, 'M')).toMatchObject({ overall: 'fit', penalty: 0 });
    // S: waist -2 (tight dev 2 -> 3), hip 0 (tight dev 4 -> 6), thigh 6 fit
    expect(size(r, 'S').penalty).toBe(9);
    expect(size(r, 'S').overall).toBe('tight');
    // L: waist 6 (loose dev 2 -> 2), hip 8 fit, thigh 12 fit
    expect(size(r, 'L').penalty).toBe(2);
  });

  it("overall is 'mixed' when some zones are tight and others loose", () => {
    // big thighs, small waist: M waist loose, thigh tight
    const r = evaluateFit({ waist: 66, hip: 98, thigh: 64 }, bottomChart);
    expect(size(r, 'M').overall).toBe('mixed');
  });

  it('dress (high stretch) accepts negative ease', () => {
    const r = evaluateFit({ chest: 90, waist: 74, hip: 96 }, dressChart);
    expect(size(r, 'S').penalty).toBe(0); // chest -2, waist 2, hip -4 (== min, inclusive)
    expect(size(r, 'M').penalty).toBe(0); // chest 2, waist 6 (== max, inclusive), hip 0
    expect(r.recommended).toBe('M'); // M is closer to the middle of the ranges
  });

  it('the same body is judged more strictly in a non-stretch fabric than a stretch fabric', () => {
    const rigid: SizeChart = { ...dressChart, stretch: 'none' };
    const body = { chest: 90, waist: 74, hip: 96 };
    expect(size(evaluateFit(body, rigid), 'S').overall).toBe('tight');
    expect(size(evaluateFit(body, dressChart), 'S').overall).toBe('fit');
  });
});

describe('missing data', () => {
  it('skips zones the body does not provide', () => {
    const r = evaluateFit({ waist: 74, hip: 98 }, bottomChart);
    expect(size(r, 'M').zones.map((z) => z.zone)).toEqual(['waist', 'hip']);
  });

  it('skips zones that are not listed for every size in the chart', () => {
    const chart: SizeChart = {
      ...bottomChart,
      sizes: [{ label: 'S', waist: 36, hip: 49 }, { label: 'M', waist: 38, hip: 51, thigh: 32.5 }],
    };
    const r = evaluateFit({ waist: 74, hip: 98, thigh: 56 }, chart);
    expect(size(r, 'M').zones.map((z) => z.zone)).toEqual(['waist', 'hip']);
  });

  it('ignores zones the category has no rule for (thigh on a top)', () => {
    const chart: SizeChart = { ...topChart, sizes: [{ label: 'M', chest: 52, thigh: 30 }] };
    const r = evaluateFit({ chest: 96, thigh: 56 }, chart);
    expect(size(r, 'M').zones.map((z) => z.zone)).toEqual(['chest']);
  });

  it('throws NO_COMPARABLE_ZONES when nothing lines up', () => {
    expect(() => evaluateFit({ chest: 96 }, bottomChart)).toThrowError(FitError);
    try {
      evaluateFit({ chest: 96 }, bottomChart);
    } catch (e) {
      expect((e as FitError).code).toBe('NO_COMPARABLE_ZONES');
    }
  });
});

describe('explanations', () => {
  it('ko headline matches the plan format', () => {
    const r = evaluateFit({ chest: 96 }, topChart, { locale: 'ko' });
    expect(r.explanation).toBe('추천: M — 가슴 여유 8cm(핏)');
    expect(size(r, 'S').text).toBe('S: 가슴 여유 2cm(타이트)');
  });

  it('ko: negative ease reads as "작음" (garment smaller than body), even when the verdict is fit', () => {
    const r = evaluateFit({ chest: 104 }, topChart);
    expect(size(r, 'S').text).toBe('S: 가슴 6cm 작음(타이트)');
    // stretch dress: hip ease -4 is still a fit
    const dress = evaluateFit({ chest: 90, waist: 74, hip: 96 }, dressChart);
    expect(size(dress, 'S').text).toContain('엉덩이 4cm 작음(핏)');
  });

  it('ko is the default locale', () => {
    expect(evaluateFit({ chest: 96 }, topChart).explanation).toMatch(/^추천: M/);
  });

  it('en headline', () => {
    const r = evaluateFit({ chest: 96 }, topChart, { locale: 'en' });
    expect(r.explanation).toBe('Recommended: M — chest +8cm (fit)');
    expect(size(r, 'S').text).toBe('S: chest +2cm (tight)');
  });

  it('poor status says no size fits and names the offending zone', () => {
    expect(evaluateFit({ chest: 120 }, topChart).explanation).toContain('맞는 사이즈가 없어요');
    expect(evaluateFit({ chest: 120 }, topChart, { locale: 'en' }).explanation).toContain('No size fits well');
  });

  it('flags the ease table as placeholder data', () => {
    expect(evaluateFit({ chest: 96 }, topChart).easeTable).toEqual({ version: 'placeholder-0.1', validated: false });
  });
});

describe('input validation', () => {
  const bad: Array<[string, () => unknown, string]> = [
    ['NaN body value', () => evaluateFit({ chest: NaN }, topChart), 'INVALID_BODY'],
    ['negative body value', () => evaluateFit({ chest: -5 }, topChart), 'INVALID_BODY'],
    ['absurd body value', () => evaluateFit({ chest: 900 }, topChart), 'INVALID_BODY'],
    ['empty sizes', () => evaluateFit({ chest: 96 }, { ...topChart, sizes: [] }), 'INVALID_CHART'],
    [
      'duplicate labels',
      () => evaluateFit({ chest: 96 }, { ...topChart, sizes: [{ label: 'M', chest: 52 }, { label: 'M', chest: 54 }] }),
      'INVALID_CHART',
    ],
    ['blank label', () => evaluateFit({ chest: 96 }, { ...topChart, sizes: [{ label: ' ', chest: 52 }] }), 'INVALID_CHART'],
    ['zero chart value', () => evaluateFit({ chest: 96 }, { ...topChart, sizes: [{ label: 'M', chest: 0 }] }), 'INVALID_CHART'],
    [
      'chart girth out of range after conversion',
      () => evaluateFit({ chest: 96 }, { ...topChart, sizes: [{ label: 'M', chest: 200 }] }),
      'INVALID_CHART',
    ],
    [
      'unknown category',
      () => evaluateFit({ chest: 96 }, { ...topChart, category: 'hat' as never }),
      'INVALID_CHART',
    ],
  ];
  it.each(bad)('%s', (_name, run, code) => {
    expect(run).toThrowError(FitError);
    try {
      run();
    } catch (e) {
      expect((e as FitError).code).toBe(code);
    }
  });

  it('does not mutate its inputs', () => {
    const body = Object.freeze({ chest: 96 });
    const chart = JSON.parse(JSON.stringify(topChart)) as SizeChart;
    const frozen = JSON.stringify(chart);
    evaluateFit(body, chart);
    expect(JSON.stringify(chart)).toBe(frozen);
  });
});

describe('sample products', () => {
  it('every sample chart evaluates for a representative body', () => {
    const body = { chest: 90, waist: 74, hip: 96, thigh: 56 };
    for (const p of SAMPLE_PRODUCTS) {
      const r = evaluateFit(body, p.chart);
      expect(r.sizes.length).toBe(p.chart.sizes.length);
      expect(r.closest).toBeTruthy();
    }
  });
});
