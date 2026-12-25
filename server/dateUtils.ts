/**
 * IST (UTC+05:30) date resolution & validation helpers for Dellivery re-attempts.
 * Rule from brief & TMS docs: re-attempt dates must be today to 3 days ahead (IST), NOT Sunday.
 */

export type Slot = 'morning' | 'afternoon' | 'evening';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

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
  rawOffset: number;
  rolledFromSunday: boolean;
  clampedToWindow: boolean;
  dayName: string;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function resolveReattemptDate(dayOffset: number, now: Date = new Date()): ResolvedDate {
  const today = getIstToday(now);
  let clamped = false;
  let offset = dayOffset;
  if (offset < 0) {
    offset = 0;
    clamped = true;
  }
  if (offset > 3) {
    offset = 3;
    clamped = true;
  }

  let target = addDaysUTC(today, offset);
  let rolledFromSunday = false;
  if (isSundayUTC(target)) {
    rolledFromSunday = true;
    // Move forward to Monday if within 3 days; otherwise step back to Saturday
    if (offset + 1 <= 3) {
      target = addDaysUTC(target, 1);
    } else {
      target = addDaysUTC(target, -1);
    }
  }

  return {
    date: formatDateISO(target),
    rawOffset: dayOffset,
    rolledFromSunday,
    clampedToWindow: clamped,
    dayName: DAY_NAMES[target.getUTCDay()],
  };
}

export function isValidReattemptDate(dateStr: string, now: Date = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const candidate = new Date(Date.UTC(y, m - 1, d));
  if (isSundayUTC(candidate)) return false;
  const today = getIstToday(now);
  const diffDays = Math.round((candidate.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  return diffDays >= 0 && diffDays <= 3;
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
