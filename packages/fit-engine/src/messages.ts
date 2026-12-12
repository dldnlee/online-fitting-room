import type { FitStatus, Locale, Verdict, ZoneResult, Zone } from './types';

const ZONE_NAME: Record<Locale, Record<Zone, string>> = {
  ko: { chest: '가슴', waist: '허리', hip: '엉덩이', thigh: '허벅지' },
  en: { chest: 'chest', waist: 'waist', hip: 'hip', thigh: 'thigh' },
};

const VERDICT_NAME: Record<Locale, Record<Verdict, string>> = {
  ko: { tight: '타이트', fit: '핏', loose: '여유' },
  en: { tight: 'tight', fit: 'fit', loose: 'loose' },
};

/** 8 -> "8", 8.5 -> "8.5" */
function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function zonePhrase(z: ZoneResult, locale: Locale): string {
  const name = ZONE_NAME[locale][z.zone];
  const verdict = VERDICT_NAME[locale][z.verdict];
  if (locale === 'ko') {
    // Negative ease = garment smaller than the body. "작음" (smaller) stays accurate for stretch fabrics
    // where that is still a "fit"; "부족" (lacking) would contradict the verdict.
    const amount = z.ease >= 0 ? `여유 ${fmt(z.ease)}cm` : `${fmt(-z.ease)}cm 작음`;
    return `${name} ${amount}(${verdict})`;
  }
  const sign = z.ease >= 0 ? '+' : '-';
  return `${name} ${sign}${fmt(Math.abs(z.ease))}cm (${verdict})`;
}

export function sizeText(label: string, zones: ZoneResult[], locale: Locale): string {
  return `${label}: ${zones.map((z) => zonePhrase(z, locale)).join(', ')}`;
}

export function headline(
  label: string,
  status: FitStatus,
  zones: ZoneResult[],
  locale: Locale,
): string {
  const phrases = zones.map((z) => zonePhrase(z, locale)).join(', ');
  if (locale === 'ko') {
    if (status === 'good') return `추천: ${label} — ${phrases}`;
    if (status === 'compromise') return `추천: ${label} — ${phrases} · 일부 부위는 완벽하게 맞지 않아요`;
    const bad = zones.filter((z) => z.severe).map((z) => `${ZONE_NAME.ko[z.zone]} ${VERDICT_NAME.ko[z.verdict]}`);
    return `맞는 사이즈가 없어요. 가장 가까운 ${label}도 ${bad.join(', ')}합니다 — ${phrases}`;
  }
  if (status === 'good') return `Recommended: ${label} — ${phrases}`;
  if (status === 'compromise') return `Recommended: ${label} — ${phrases} · not a perfect fit in every zone`;
  const bad = zones.filter((z) => z.severe).map((z) => `${ZONE_NAME.en[z.zone]} ${VERDICT_NAME.en[z.verdict]}`);
  return `No size fits well. Closest is ${label}, but ${bad.join(', ')} — ${phrases}`;
}
