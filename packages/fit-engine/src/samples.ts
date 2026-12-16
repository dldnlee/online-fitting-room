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
      // short sleeves: no sleeve column (sleeves are only compared for long-sleeved garments)
      sizes: [
        { label: 'S', chest: 49, shoulder: 38, length: 64 },
        { label: 'M', chest: 52, shoulder: 40, length: 66 },
        { label: 'L', chest: 55, shoulder: 42, length: 68 },
        { label: 'XL', chest: 58, shoulder: 44, length: 70 },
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
        { label: 'S', waist: 36, hip: 49, thigh: 31, length: 98 },
        { label: 'M', waist: 38, hip: 51, thigh: 32.5, length: 100 },
        { label: 'L', waist: 40, hip: 53, thigh: 34, length: 102 },
        { label: 'XL', waist: 42, hip: 55, thigh: 35.5, length: 104 },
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
  {
    id: 'classic-shirt',
    name: { ko: '클래식 긴팔 셔츠 (비신축)', en: 'Classic long-sleeve shirt (non-stretch)' },
    category: 'top',
    chart: {
      category: 'top',
      stretch: 'none',
      basis: 'flat',
      sleeveStyle: 'long',
      // chest is a flat width (x2); shoulder, sleeve and length are straight lengths as listed
      sizes: [
        { label: 'S', chest: 49, shoulder: 40, sleeve: 55, length: 66 },
        { label: 'M', chest: 52, shoulder: 42, sleeve: 57, length: 68 },
        { label: 'L', chest: 55, shoulder: 44, sleeve: 59, length: 70 },
        { label: 'XL', chest: 58, shoulder: 46, sleeve: 61, length: 72 },
      ],
    },
  },
  {
    id: 'stripe-longsleeve',
    name: { ko: '스트라이프 긴소매 티셔츠 (오버핏, 비신축)', en: 'Striped long-sleeve tee (oversized, non-stretch)' },
    category: 'top',
    chart: {
      category: 'top',
      stretch: 'none',
      basis: 'flat',
      sleeveStyle: 'long',
      // a drop-shoulder cut: the shoulder seam sits well down the upper arm, so the shoulder width is wide
      sizes: [
        { label: 'S', chest: 51.5, shoulder: 50, sleeve: 56, length: 68 },
        { label: 'M', chest: 55, shoulder: 52, sleeve: 57, length: 70 },
        { label: 'L', chest: 58.5, shoulder: 54, sleeve: 58, length: 72 },
        { label: 'XL', chest: 62, shoulder: 56, sleeve: 59, length: 74 },
      ],
    },
  },
];
