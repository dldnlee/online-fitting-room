import { isLinearZone, type FitStatus, type Locale, type Verdict, type ZoneResult, type Zone } from './types';

const ZONE_NAME: Record<Locale, Record<Zone, string>> = {
  ko: { chest: '가슴', waist: '허리', hip: '엉덩이', thigh: '허벅지', shoulder: '어깨', sleeve: '소매', length: '총장' },
  en: { chest: 'chest', waist: 'waist', hip: 'hip', thigh: 'thigh', shoulder: 'shoulder', sleeve: 'sleeve', length: 'length' },
};

type VerdictWords = Record<Verdict, string>;

/** Girth zones read tight/fit/loose; the verdict of a linear zone is worded for what it measures. */
const VERDICT_NAME: Record<Locale, { girth: VerdictWords; shoulder: VerdictWords; extent: VerdictWords }> = {
  ko: {
    girth: { tight: '타이트', fit: '핏', loose: '여유' },
    shoulder: { tight: '좁음', fit: '핏', loose: '넓음' },
    extent: { tight: '짧음', fit: '핏', loose: '김' }, // sleeve and length
  },
  en: {
    girth: { tight: 'tight', fit: 'fit', loose: 'loose' },
    shoulder: { tight: 'narrow', fit: 'fit', loose: 'wide' },
    extent: { tight: 'short', fit: 'fit', loose: 'long' },
  },
};

function verdictWord(zone: Zone, verdict: Verdict, locale: Locale): string {
  const words = VERDICT_NAME[locale];
  return (zone === 'shoulder' ? words.shoulder : isLinearZone(zone) ? words.extent : words.girth)[verdict];
}

/** 8 -> "8", 8.5 -> "8.5" */
function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function zonePhrase(z: ZoneResult, locale: Locale): string {
  const name = ZONE_NAME[locale][z.zone];
  const verdict = verdictWord(z.zone, z.verdict, locale);

  if (z.kind === 'linear') {
    // The raw ease of a length (e.g. garment length minus back length) means nothing to a shopper, so say
    // only whether it suits, or by how much it is off.
    if (z.verdict === 'fit') return locale === 'ko' ? `${name} 적당` : `${name} OK`;
    return `${name} ${fmt(z.deviation)}cm ${verdict}`;
  }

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
    const severe = zones.filter((z) => z.severe);
    const bad = severe.map((z) => `${ZONE_NAME.ko[z.zone]} ${verdictWord(z.zone, z.verdict, 'ko')}`);
    // "타이트합니다" reads right after a girth verdict; "짧음합니다" does not, so lengths get a noun ending.
    const ending = severe.every((z) => z.kind === 'girth') ? '합니다' : ' 상태입니다';
    return `맞는 사이즈가 없어요. 가장 가까운 ${label}도 ${bad.join(', ')}${ending} — ${phrases}`;
  }
  if (status === 'good') return `Recommended: ${label} — ${phrases}`;
  if (status === 'compromise') return `Recommended: ${label} — ${phrases} · not a perfect fit in every zone`;
  const bad = zones.filter((z) => z.severe).map((z) => `${ZONE_NAME.en[z.zone]} ${verdictWord(z.zone, z.verdict, 'en')}`);
  return `No size fits well. Closest is ${label}, but ${bad.join(', ')} — ${phrases}`;
}
