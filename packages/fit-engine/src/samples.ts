import type { Category, SizeChart } from './types';

export interface SampleProduct {
  id: string;
  name: { ko: string; en: string };
  category: Category;
  chart: SizeChart;
}

/**
 * Made-up size charts for demos and tests. They are not real products.
 * Charts follow the common KR convention: 단면 (flat width, cm).
 */
export const SAMPLE_PRODUCTS: SampleProduct[] = [
  {
    id: 'basic-tee',
    name: { ko: '베이직 반팔 티셔츠 (비신축)', en: 'Basic short-sleeve tee (non-stretch)' },
    category: 'top',
    chart: {
      category: 'top',
      stretch: 'none',
      basis: 'flat',
      sizes: [
        { label: 'S', chest: 49 },
        { label: 'M', chest: 52 },
        { label: 'L', chest: 55 },
        { label: 'XL', chest: 58 },
      ],
    },
  },
  {
    id: 'wide-denim',
    name: { ko: '와이드 데님 팬츠 (비신축)', en: 'Wide denim pants (non-stretch)' },
    category: 'bottom',
    chart: {
      category: 'bottom',
      stretch: 'none',
      basis: 'flat',
      sizes: [
        { label: 'S', waist: 36, hip: 49, thigh: 31 },
        { label: 'M', waist: 38, hip: 51, thigh: 32.5 },
        { label: 'L', waist: 40, hip: 53, thigh: 34 },
        { label: 'XL', waist: 42, hip: 55, thigh: 35.5 },
      ],
    },
  },
  {
    id: 'knit-dress',
    name: { ko: '스트레치 니트 원피스 (고신축)', en: 'Stretch knit dress (high stretch)' },
    category: 'dress',
    chart: {
      category: 'dress',
      stretch: 'high',
      basis: 'flat',
      sizes: [
        { label: 'S', chest: 44, waist: 38, hip: 46 },
        { label: 'M', chest: 46, waist: 40, hip: 48 },
        { label: 'L', chest: 48, waist: 42, hip: 50 },
        { label: 'XL', chest: 50, waist: 44, hip: 52 },
      ],
    },
  },
];
