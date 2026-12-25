/**
 * IST (UTC+05:30) date resolution & validation helpers for Dellivery re-attempts.
 * Rule from brief & TMS docs: re-attempt dates must be today to 3 days ahead (IST), NOT Sunday.
 */

export type Slot = 'morning' | 'afternoon' | 'evening';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_MAP: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
  september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

export function getIstToday(now: Date = new Date()): Date {
  const istMs = now.getTime() + IST_OFFSET_MS;
  const d = new Date(istMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function formatDateISO(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDaysUTC(base: Date, days: number): Date {
  const d = new Date(base.getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

export function isSundayUTC(d: Date): boolean {
  return d.getUTCDay() === 0;
}

export interface ResolvedDate {
  date: string; // YYYY-MM-DD in IST
  requestedDate: string; // Original requested YYYY-MM-DD before roll-forward/clamping
  rawOffset: number;
  rolledFromSunday: boolean;
  clampedToWindow: boolean;
  unavailableReason?: 'past' | 'beyond_window' | 'sunday' | 'invalid';
  dayName: string;
}

export function resolveReattemptDate(dayOffset: number, now: Date = new Date()): ResolvedDate {
  const today = getIstToday(now);
  const requested = addDaysUTC(today, dayOffset);
  let clamped = false;
  let unavailableReason: ResolvedDate['unavailableReason'];
  let offset = dayOffset;

  if (offset < 0) {
    offset = 0;
    clamped = true;
    unavailableReason = 'past';
  }
  if (offset > 3) {
    offset = 3;
    clamped = true;
    unavailableReason = 'beyond_window';
  }

  let target = addDaysUTC(today, offset);
  let rolledFromSunday = false;
  if (isSundayUTC(target)) {
    rolledFromSunday = true;
    unavailableReason = unavailableReason || 'sunday';
    if (offset + 1 <= 3) {
      target = addDaysUTC(target, 1);
    } else {
      target = addDaysUTC(target, -1);
    }
  }

  return {
    date: formatDateISO(target),
    requestedDate: formatDateISO(requested),
    rawOffset: dayOffset,
    rolledFromSunday,
    clampedToWindow: clamped,
    unavailableReason,
    dayName: DAY_NAMES[target.getUTCDay()],
  };
}

/**
 * Resolves an explicit ISO date string (YYYY-MM-DD) against the IST scheduling window (0..3 days, no Sunday).
 */
export function resolveExplicitDate(dateStr: string, now: Date = new Date()): ResolvedDate {
  const today = getIstToday(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const fallback = resolveReattemptDate(1, now);
    return { ...fallback, requestedDate: dateStr, unavailableReason: 'invalid', clampedToWindow: true };
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const candidate = new Date(Date.UTC(y, m - 1, d));
  if (
    candidate.getUTCFullYear() !== y ||
    candidate.getUTCMonth() !== m - 1 ||
    candidate.getUTCDate() !== d
  ) {
    const fallback = resolveReattemptDate(1, now);
    return { ...fallback, requestedDate: dateStr, unavailableReason: 'invalid', clampedToWindow: true };
  }
  const diffDays = Math.round((candidate.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  return resolveReattemptDate(diffDays, now);
}

/**
 * Extracts explicit date expressions such as "2026-12-26", "26 Dec", "Dec 26", "26/12", or weekday names.
 */
export function parseExplicitDateFromText(text: string, now: Date = new Date()): { dateStr?: string; outOfWindowOffset?: number } {
  const lower = text.toLowerCase();
  const today = getIstToday(now);

  // Relative out-of-window expressions ("next week", "after 5 days", "in 7 days")
  if (/\b(next\s+week|agle\s+hafte|agla\s+hafta|अगले\s+हफ्ते|அடுத்த\s+வாரம்)\b/i.test(text)) {
    return { outOfWindowOffset: 7 };
  }
  const inDaysMatch = lower.match(/\b(?:in|after)\s+(\d{1,2})\s+days?\b/);
  if (inDaysMatch) {
    const n = Number(inDaysMatch[1]);
    if (!Number.isNaN(n)) return { outOfWindowOffset: n };
  }
  const hindiDaysMatch = text.match(/(\d{1,2})\s+दिन\s+बाद/);
  if (hindiDaysMatch) return { outOfWindowOffset: Number(hindiDaysMatch[1]) };

  // ISO date YYYY-MM-DD
  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso) return { dateStr: iso[1] };

  // "26 Dec" or "26th December"
  const dm = lower.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/);
  if (dm) {
    const day = Number(dm[1]);
    const month = MONTH_MAP[dm[2]];
    let year = today.getUTCFullYear();
    const candidate = new Date(Date.UTC(year, month, day));
    if (candidate.getTime() < today.getTime() - 30 * 86400_000) year += 1;
    return { dateStr: formatDateISO(new Date(Date.UTC(year, month, day))) };
  }

  // "Dec 26"
  const md = lower.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (md) {
    const month = MONTH_MAP[md[1]];
    const day = Number(md[2]);
    let year = today.getUTCFullYear();
    const candidate = new Date(Date.UTC(year, month, day));
    if (candidate.getTime() < today.getTime() - 30 * 86400_000) year += 1;
    return { dateStr: formatDateISO(new Date(Date.UTC(year, month, day))) };
  }

  // "26/12" or "26-12"
  const slash = text.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](20\d{2}))?\b/);
  if (slash) {
    const day = Number(slash[1]);
    const month = Number(slash[2]) - 1;
    const year = slash[3] ? Number(slash[3]) : today.getUTCFullYear();
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      return { dateStr: formatDateISO(new Date(Date.UTC(year, month, day))) };
    }
  }

  // Weekday names ("on monday", "sunday", "सोमवार", "रविवार", "ஞாயிறு")
  const weekdayChecks: Array<[RegExp, number]> = [
    [/\b(sunday|sun)\b|रविवार|ஞாயிறு/i, 0],
    [/\b(monday|mon)\b|सोमवार|திங்கள்/i, 1],
    [/\b(tuesday|tue|tues)\b|मंगलवार|செவ்வாய்/i, 2],
    [/\b(wednesday|wed)\b|बुधवार|புதன்/i, 3],
    [/\b(thursday|thu|thur|thurs)\b|गुरुवार|வியாழன்/i, 4],
    [/\b(friday|fri)\b|शुक्रवार|வெள்ளி/i, 5],
    [/\b(saturday|sat)\b|शनिवार|சனி/i, 6],
  ];
  for (const [re, targetDow] of weekdayChecks) {
    if (re.test(text)) {
      let diff = (targetDow - today.getUTCDay() + 7) % 7;
      if (diff === 0) diff = 0; // Same weekday today
      return { outOfWindowOffset: diff };
    }
  }

  return {};
}

export function isValidReattemptDate(dateStr: string, now: Date = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const candidate = new Date(Date.UTC(y, m - 1, d));
  if (
    candidate.getUTCFullYear() !== y ||
    candidate.getUTCMonth() !== m - 1 ||
    candidate.getUTCDate() !== d
  ) return false;
  if (isSundayUTC(candidate)) return false;
  const today = getIstToday(now);
  const diffDays = Math.round((candidate.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  return diffDays >= 0 && diffDays <= 3;
}

export function isProposalExpired(dateStr: string | undefined, proposedAtIso: string | undefined, now: Date = new Date()): boolean {
  if (dateStr && !isValidReattemptDate(dateStr, now)) return true;
  if (proposedAtIso) {
    const ageMs = now.getTime() - new Date(proposedAtIso).getTime();
    if (ageMs > 24 * 60 * 60 * 1000) return true;
  }
  return false;
}

export function formatSlotLabel(slot: Slot, lang: 'en' | 'hinglish' | 'hi' | 'ta'): string {
  const map: Record<typeof lang, Record<Slot, string>> = {
    en: { morning: 'morning (9 AM–1 PM)', afternoon: 'afternoon (1 PM–5 PM)', evening: 'evening (5 PM–9 PM)' },
    hinglish: { morning: 'subah (9 AM–1 PM)', afternoon: 'dopahar (1 PM–5 PM)', evening: 'shaam (5 PM–9 PM)' },
    hi: { morning: 'सुबह (9 AM–1 PM)', afternoon: 'दोपहर (1 PM–5 PM)', evening: 'शाम (5 PM–9 PM)' },
    ta: { morning: 'காலை (9 AM–1 PM)', afternoon: 'மதியம் (1 PM–5 PM)', evening: 'மாலை (5 PM–9 PM)' },
  };
  return map[lang][slot];
}

export function formatDateFriendly(dateStr: string, lang: 'en' | 'hinglish' | 'hi' | 'ta'): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dayNamesEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayNamesHi = ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'];
  const dayNamesTa = ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'];
  const dow = dt.getUTCDay();
  if (lang === 'hi') return `${dayNamesHi[dow]}, ${d} ${months[m - 1]}`;
  if (lang === 'ta') return `${dayNamesTa[dow]}, ${d} ${months[m - 1]}`;
  return `${dayNamesEn[dow]}, ${d} ${months[m - 1]}`;
}
