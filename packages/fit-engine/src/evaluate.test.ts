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

// A long-sleeved top with every linear zone. Chest is a flat width (x2); the rest are lengths as listed.
const shirtChart: SizeChart = {
  category: 'top',
  stretch: 'none',
  basis: 'flat',
  sleeveStyle: 'long',
  sizes: [
    { label: 'S', chest: 49, shoulder: 40, sleeve: 55, length: 66 },
    { label: 'M', chest: 52, shoulder: 42, sleeve: 57, length: 68 },
    { label: 'L', chest: 55, shoulder: 44, sleeve: 59, length: 70 },
  ],
};
// top / none: chest +6..+14, shoulder -1..+3, sleeve -3..+3, length (vs back length) +20..+32
const shirtBody = { chest: 96, shoulder: 40, sleeve: 54, backLength: 40 };

const size = (r: ReturnType<typeof evaluateFit>, label: string) => r.sizes.find((s) => s.label === label)!;
const zoneOf = (r: ReturnType<typeof evaluateFit>, label: string, zone: string) =>
  size(r, label).zones.find((z) => z.zone === zone)!;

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
    expect(evaluateFit({ chest: 96 }, topChart).easeTable).toEqual({ version: 'placeholder-0.2', validated: false });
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
    ['absurd shoulder width', () => evaluateFit({ chest: 96, shoulder: 200 }, shirtChart), 'INVALID_BODY'],
    ['tiny leg length', () => evaluateFit({ waist: 74, legLength: 10 }, shirtChart), 'INVALID_BODY'],
    ['NaN back length', () => evaluateFit({ chest: 96, backLength: NaN }, shirtChart), 'INVALID_BODY'],
    [
      'chart sleeve out of range',
      () => evaluateFit({ chest: 96, sleeve: 54 }, { ...shirtChart, sizes: [{ label: 'M', chest: 52, sleeve: 500 }] }),
      'INVALID_CHART',
    ],
    [
      'zero chart length',
      () => evaluateFit({ chest: 96, backLength: 40 }, { ...shirtChart, sizes: [{ label: 'M', chest: 52, length: 0 }] }),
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

describe('linear zones: shoulder, sleeve, length', () => {
  it('compares listed lengths as they are (never doubled) against the matching body measurement', () => {
    const r = evaluateFit(shirtBody, shirtChart);
    expect(zoneOf(r, 'M', 'shoulder')).toMatchObject({
      kind: 'linear',
      bodyKey: 'shoulder',
      bodyGirth: 40,
      garmentGirth: 42,
      ease: 2,
      verdict: 'fit',
    });
    expect(zoneOf(r, 'M', 'sleeve')).toMatchObject({ kind: 'linear', bodyKey: 'sleeve', garmentGirth: 57, ease: 3, verdict: 'fit' });
    // top length is compared with the back length
    expect(zoneOf(r, 'M', 'length')).toMatchObject({ kind: 'linear', bodyKey: 'backLength', garmentGirth: 68, ease: 28, verdict: 'fit' });
    expect(zoneOf(r, 'M', 'chest')).toMatchObject({ kind: 'girth', bodyKey: 'chest', garmentGirth: 104 });
  });

  it('is unaffected by basis, which only applies to girth zones', () => {
    for (const basis of ['flat', 'girth'] as const) {
      const r = evaluateFit(shirtBody, { ...shirtChart, basis });
      expect(zoneOf(r, 'M', 'shoulder').garmentGirth).toBe(42);
      expect(zoneOf(r, 'M', 'length').garmentGirth).toBe(68);
    }
  });

  it('recommends the size that fits every zone, and ranks the others by weighted penalty', () => {
    const r = evaluateFit(shirtBody, shirtChart);
    expect(r.recommended).toBe('M');
    expect(r.status).toBe('good');
    expect(size(r, 'M').penalty).toBe(0);
    // S: chest ease 2 -> tight by 4 -> 1.5 x 4 = 6; the linear zones all fit
    expect(size(r, 'S').penalty).toBe(6);
    // L: chest 14 fits; shoulder +4 -> loose by 1 (weight 0.8); sleeve +5 -> loose by 2 (weight 0.5)
    expect(size(r, 'L').penalty).toBe(1.8);
    expect(r.ranking).toEqual(['M', 'L', 'S']);
  });

  it('shoulder range is -1..+3, inclusive', () => {
    const at = (shoulder: number) => zoneOf(evaluateFit({ chest: 96, shoulder }, shirtChart), 'M', 'shoulder');
    expect(at(43)).toMatchObject({ ease: -1, verdict: 'fit' });
    expect(at(39)).toMatchObject({ ease: 3, verdict: 'fit' });
    expect(at(44)).toMatchObject({ ease: -2, verdict: 'tight', deviation: 1 });
    expect(at(38.9)).toMatchObject({ ease: 3.1, verdict: 'loose', deviation: 0.1 });
  });

  describe('sleeve', () => {
    it('is compared only for long-sleeved garments', () => {
      const zones = (chart: SizeChart) => size(evaluateFit(shirtBody, chart), 'M').zones.map((z) => z.zone);
      expect(zones(shirtChart)).toContain('sleeve');
      expect(zones({ ...shirtChart, sleeveStyle: 'short' })).not.toContain('sleeve');
      const { sleeveStyle: _omitted, ...noStyle } = shirtChart;
      expect(zones(noStyle)).not.toContain('sleeve');
    });

    it('is skipped when the body has no arm length', () => {
      const { sleeve: _omitted, ...body } = shirtBody;
      expect(size(evaluateFit(body, shirtChart), 'M').zones.map((z) => z.zone)).not.toContain('sleeve');
    });
  });

  describe('length', () => {
    const jeans: SizeChart = {
      category: 'bottom',
      stretch: 'none',
      basis: 'flat',
      sizes: [
        { label: 'S', waist: 36, hip: 49, thigh: 31, length: 98 },
        { label: 'M', waist: 38, hip: 51, thigh: 32.5, length: 100 },
        { label: 'L', waist: 40, hip: 53, thigh: 34, length: 102 },
      ],
    };

    it('bottoms compare the garment length with the leg length, not the back length', () => {
      const r = evaluateFit({ waist: 74, hip: 98, thigh: 56, legLength: 96, backLength: 40 }, jeans);
      expect(zoneOf(r, 'M', 'length')).toMatchObject({ bodyKey: 'legLength', bodyGirth: 96, garmentGirth: 100, ease: 4, verdict: 'fit' });
    });

    it('bottom length range is -4..+6: a short leg makes the garment long, a tall one makes it short', () => {
      const at = (legLength: number) => zoneOf(evaluateFit({ waist: 74, hip: 98, legLength }, jeans), 'M', 'length');
      expect(at(106)).toMatchObject({ ease: -6, verdict: 'tight', deviation: 2 }); // pants too short
      expect(at(104)).toMatchObject({ ease: -4, verdict: 'fit' });
      expect(at(94)).toMatchObject({ ease: 6, verdict: 'fit' });
      expect(at(90)).toMatchObject({ ease: 10, verdict: 'loose', deviation: 4 }); // pants too long
    });

    it('is skipped without the body measurement it needs', () => {
      // a top needs backLength; legLength does not help
      const r = evaluateFit({ chest: 96, legLength: 96 }, shirtChart);
      expect(size(r, 'M').zones.map((z) => z.zone)).toEqual(['chest']);
    });

    it('has no rule for dresses: a listed length is ignored', () => {
      const dress: SizeChart = { ...dressChart, sizes: dressChart.sizes.map((s) => ({ ...s, length: 90 })) };
      const r = evaluateFit({ chest: 90, waist: 74, hip: 96, backLength: 40, legLength: 96 }, dress);
      expect(size(r, 'M').zones.map((z) => z.zone)).toEqual(['chest', 'waist', 'hip']);
    });

    it('throws NO_COMPARABLE_ZONES when the chart only lists a length and the body has none', () => {
      const lengthOnly: SizeChart = { ...topChart, sizes: [{ label: 'M', length: 68 }] };
      expect(() => evaluateFit({ chest: 96 }, lengthOnly)).toThrowError(/No zone can be compared/);
      expect(evaluateFit({ backLength: 40 }, lengthOnly).recommended).toBe('M');
    });
  });

  describe('severe margins', () => {
    it('sleeve is severe beyond 6 cm outside the range, not 4', () => {
      // M sleeve 57; range +-3. Arm 49 -> ease 8 -> loose by 5; arm 46 -> ease 11 -> loose by 8.
      const at = (sleeve: number) => zoneOf(evaluateFit({ chest: 96, sleeve }, shirtChart), 'M', 'sleeve');
      expect(at(49)).toMatchObject({ verdict: 'loose', deviation: 5, severe: false });
      expect(at(46)).toMatchObject({ verdict: 'loose', deviation: 8, severe: true });
    });

    it('length is severe beyond 12 cm outside the range', () => {
      // M length 68; range +20..+32 over the back length. Back 30 -> 38 -> dev 6; back 20 -> 48 -> dev 16.
      const at = (backLength: number) => zoneOf(evaluateFit({ chest: 96, backLength }, shirtChart), 'M', 'length');
      expect(at(30)).toMatchObject({ verdict: 'loose', deviation: 6, severe: false });
      expect(at(20)).toMatchObject({ verdict: 'loose', deviation: 16, severe: true });
    });

    it('shoulder keeps the default margin (4 cm)', () => {
      const at = (shoulder: number) => zoneOf(evaluateFit({ chest: 96, shoulder }, shirtChart), 'M', 'shoulder');
      expect(at(48)).toMatchObject({ verdict: 'tight', deviation: 5, severe: true });
      expect(at(46)).toMatchObject({ verdict: 'tight', deviation: 3, severe: false });
    });

    it("a severely wrong linear zone makes the status 'poor' and drops the recommendation", () => {
      const sleeveOnly: SizeChart = { ...shirtChart, sizes: [{ label: 'M', sleeve: 57 }] };
      const r = evaluateFit({ sleeve: 46 }, sleeveOnly);
      expect(r.status).toBe('poor');
      expect(r.recommended).toBeNull();
      expect(r.closest).toBe('M');
    });
  });

  describe('explanations', () => {
    it('ko: says only "적당" or how far off, in words that suit the zone', () => {
      const r = evaluateFit({ chest: 96, shoulder: 44, sleeve: 50, backLength: 40 }, shirtChart);
      // shoulder 42-44 = -2 (1 cm below the range), sleeve 57-50 = +7 (4 cm above), length 28 (fits)
      expect(size(r, 'M').text).toBe('M: 가슴 여유 8cm(핏), 어깨 1cm 좁음, 소매 4cm 김, 총장 적당');
      const short = evaluateFit({ chest: 96, sleeve: 62 }, shirtChart); // M 57 - 62 = -5 -> short by 2
      expect(size(short, 'M').text).toContain('소매 2cm 짧음');
      const wide = evaluateFit({ chest: 96, shoulder: 36 }, shirtChart); // M 42 - 36 = 6 -> wide by 3
      expect(size(wide, 'M').text).toContain('어깨 3cm 넓음');
    });

    it('en: short/long and narrow/wide, never tight/loose, for lengths', () => {
      const r = evaluateFit({ chest: 96, shoulder: 44, sleeve: 50, backLength: 40 }, shirtChart, { locale: 'en' });
      expect(size(r, 'M').text).toBe('M: chest +8cm (fit), shoulder 1cm narrow, sleeve 4cm long, length OK');
    });

    it('poor: names the zone with a verdict that reads correctly', () => {
      const sleeveOnly: SizeChart = { ...shirtChart, sizes: [{ label: 'M', sleeve: 57 }] };
      const ko = evaluateFit({ sleeve: 46 }, sleeveOnly).explanation;
      expect(ko).toContain('맞는 사이즈가 없어요');
      expect(ko).toContain('소매 김 상태입니다');
      expect(evaluateFit({ sleeve: 46 }, sleeveOnly, { locale: 'en' }).explanation).toContain('sleeve long');
    });

    it('poor: girth-only wording is unchanged', () => {
      // chest 120 vs the largest size (116) -> tight by 10 cm
      expect(evaluateFit({ chest: 120 }, topChart).explanation).toContain('가슴 타이트합니다');
    });
  });

  it('girth-only results are identical whether or not linear measurements are supplied', () => {
    // Zones are only added, never re-weighted: a chart without linear columns ignores them.
    const withExtras = evaluateFit({ ...shirtBody, legLength: 96 }, topChart);
    const plain = evaluateFit({ chest: 96 }, topChart);
    expect(withExtras).toEqual(plain);
  });
});

describe('sample products', () => {
  const body = {
    chest: 90,
    waist: 74,
    hip: 96,
    thigh: 56,
    shoulder: 40,
    sleeve: 54,
    backLength: 39,
    legLength: 96,
  };

  it('every sample chart evaluates for a representative body', () => {
    for (const p of SAMPLE_PRODUCTS) {
      const r = evaluateFit(body, p.chart);
      expect(r.sizes.length).toBe(p.chart.sizes.length);
      expect(r.closest).toBeTruthy();
    }
  });

  it('every sample chart still evaluates when the body has girths only', () => {
    for (const p of SAMPLE_PRODUCTS) {
      expect(evaluateFit({ chest: 90, waist: 74, hip: 96, thigh: 56 }, p.chart).closest).toBeTruthy();
    }
  });

  it('samples use the linear zones that suit them', () => {
    const zonesOf = (id: string) =>
      evaluateFit(body, SAMPLE_PRODUCTS.find((p) => p.id === id)!.chart).sizes[0]!.zones.map((z) => z.zone);
    expect(zonesOf('basic-tee')).toEqual(['chest', 'shoulder', 'length']); // short sleeves: no sleeve
    expect(zonesOf('classic-shirt')).toEqual(['chest', 'shoulder', 'sleeve', 'length']);
    expect(zonesOf('wide-denim')).toEqual(['waist', 'hip', 'thigh', 'length']);
    expect(zonesOf('knit-dress')).toEqual(['chest', 'waist', 'hip']);
  });
});
