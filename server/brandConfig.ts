export type Language = 'en' | 'hinglish' | 'hi' | 'ta';
export type BrandTone = 'friendly' | 'professional' | 'concise' | 'warm';
export type AllowedAction = 'reattempt' | 'address_update' | 'prepaid' | 'rto';

export interface BrandConfig {
  brand: string;
  tone: BrandTone;
  allowedActions: AllowedAction[];
  languages: Language[];
  enableVoiceEscalation: boolean;
  maxReminders: number;
  customSignoff?: string;
}

export const DEFAULT_BRAND_CONFIG: BrandConfig = {
  brand: 'DEFAULT',
  tone: 'friendly',
  allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
  languages: ['en', 'hinglish', 'hi', 'ta'],
  enableVoiceEscalation: true,
  maxReminders: 1,
};

export const INITIAL_BRAND_CONFIGS: BrandConfig[] = [
  { brand: 'Wakefit', tone: 'warm', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'Team Wakefit via Dellivery' },
  { brand: 'Plum', tone: 'friendly', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'Plum Goodness Care' },
  { brand: 'Bewakoof', tone: 'friendly', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'Bewakoof Express' },
  { brand: 'boAt', tone: 'concise', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'boAt Logistics' },
  { brand: 'Snitch', tone: 'concise', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'Snitch Delivery Desk' },
  { brand: 'Sugar Cosmetics', tone: 'warm', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'SUGAR Care Team' },
  { brand: 'The Souled Store', tone: 'friendly', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'The Souled Store Support' },
  { brand: 'Lenskart Lite', tone: 'professional', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'Lenskart Delivery Support' },
  { brand: 'Bombay Shaving Co', tone: 'professional', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'BSC Operations' },
  { brand: 'Mamaearth', tone: 'warm', allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'], enableVoiceEscalation: true, maxReminders: 1, customSignoff: 'Mamaearth Care' },
];

export function normalizePreferredLanguage(lang: string | null | undefined): Language {
  if (!lang) return 'en';
  const l = lang.toLowerCase().trim();
  if (l === 'hi' || l === 'hindi') return 'hi';
  if (l === 'ta' || l === 'tamil') return 'ta';
  if (l === 'hinglish' || l === 'hi-en' || l === 'en-hi') return 'hinglish';
  return 'en';
}
