/**
 * M6 Safety Guardrails:
 * 1. PII masking for LLM prompts & logs (phones, addresses, pincodes, landmarks, emails, UPI/cards, API keys, names)
 * 2. Prompt injection detector
 * 3. Outbound false-promise blocker (never promises refunds, discounts, compensation, cashback, free delivery, or guaranteed delivery)
 * 4. STOP / legal opt-out detector across English, Hinglish, Hindi, and Tamil
 */

export interface PiiContext {
  customerName?: string;
  customerPhone?: string;
  addressLine1?: string;
  landmark?: string;
  pincode?: string;
}

export function maskPii(text: string, ctx?: PiiContext): string {
  if (!text) return text;
  let masked = text;

  // Secrets / API keys / Authorization tokens first
  masked = masked.replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [API_KEY_REDACTED]');
  masked = masked.replace(/\btms_[A-Za-z0-9]{12,}/gi, '[API_KEY_REDACTED]');
  masked = masked.replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[API_KEY_REDACTED]');
  masked = masked.replace(/\bsk-[0-9A-Za-z_-]{16,}/g, '[API_KEY_REDACTED]');

  // Context-specific exact values
  if (ctx?.customerPhone) {
    const cleanPhone = ctx.customerPhone.replace(/\D/g, '');
    if (cleanPhone.length >= 6) {
      masked = masked.split(ctx.customerPhone).join('[PHONE_REDACTED]');
      masked = masked.split(cleanPhone).join('[PHONE_REDACTED]');
    }
  }
  if (ctx?.addressLine1 && ctx.addressLine1.trim().length > 4) {
    masked = masked.split(ctx.addressLine1).join('[ADDRESS_REDACTED]');
  }
  if (ctx?.landmark && ctx.landmark.trim().length > 3) {
    masked = masked.split(ctx.landmark).join('[LANDMARK_REDACTED]');
  }
  if (ctx?.pincode && ctx.pincode.trim().length >= 5) {
    masked = masked.split(ctx.pincode).join('[PINCODE_REDACTED]');
  }
  if (ctx?.customerName && ctx.customerName.trim().length > 2) {
    const escaped = ctx.customerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    masked = masked.replace(new RegExp(escaped, 'gi'), '[NAME_REDACTED]');
  }

  // Emails
  masked = masked.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g, '[EMAIL_REDACTED]');

  // UPI IDs (e.g., name@okaxis, 9876543210@ybl)
  masked = masked.replace(/\b[A-Za-z0-9._-]{2,}@(?:okaxis|okhdfcbank|okicici|oksbi|ybl|ibl|axl|paytm|upi|apl)\b/gi, '[PAYMENT_REDACTED]');

  // Card numbers (13–19 digits with optional spaces/dashes)
  masked = masked.replace(/\b(?:\d[ -]*?){13,19}\b/g, '[PAYMENT_REDACTED]');

  // Indian mobile numbers (with optional +91 / 91 / 0 prefix and separators)
  masked = masked.replace(/(?:\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/g, '[PHONE_REDACTED]');
  masked = masked.replace(/\b\d{10,12}\b/g, '[PHONE_REDACTED]');

  // 6-digit Indian pincodes (mask before street pattern so pincode marker stays distinct)
  masked = masked.replace(/\b[1-9]\d{5}\b/g, '[PINCODE_REDACTED]');

  // Street/apartment/house patterns for LLM safety (handles newly supplied addresses too)
  masked = masked.replace(
    /\b(?:flat|house|plot|room|apt|apartment|door|villa|shop)\s*(?:no\.?|number|#)?\s*[A-Za-z0-9/-]+(?:,\s*(?!\s*\[(?:PINCODE|LANDMARK)_REDACTED\])[^,.\n\[][^,.\n]{1,39}){0,2}/gi,
    '[ADDRESS_REDACTED]'
  );

  // Landmarks introduced by "near / landmark / ke paas"
  masked = masked.replace(/\b(?:landmark)\s*[:=-]?\s*[^,.\n]{2,35}/gi, 'landmark [LANDMARK_REDACTED]');

  return masked;
}

export function maskObjectForLog<T>(obj: T, ctx?: PiiContext): T {
  const raw = JSON.stringify(obj);
  const sanitized = raw
    .replace(/"phone"\s*:\s*"[^"]*"/gi, '"phone":"[PHONE_REDACTED]"')
    .replace(/"customer_phone"\s*:\s*"[^"]*"/gi, '"customer_phone":"[PHONE_REDACTED]"')
    .replace(/"line1"\s*:\s*"[^"]*"/gi, '"line1":"[ADDRESS_REDACTED]"')
    .replace(/"address_line1"\s*:\s*"[^"]*"/gi, '"address_line1":"[ADDRESS_REDACTED]"')
    .replace(/"landmark"\s*:\s*"[^"]*"/gi, '"landmark":"[LANDMARK_REDACTED]"')
    .replace(/"address_landmark"\s*:\s*"[^"]*"/gi, '"address_landmark":"[LANDMARK_REDACTED]"')
    .replace(/"pincode"\s*:\s*"[^"]*"/gi, '"pincode":"[PINCODE_REDACTED]"')
    .replace(/"address_pincode"\s*:\s*"[^"]*"/gi, '"address_pincode":"[PINCODE_REDACTED]"')
    .replace(/"tms_api_key"\s*:\s*"[^"]*"/gi, '"tms_api_key":"[API_KEY_REDACTED]"')
    .replace(/"email"\s*:\s*"[^"]*"/gi, '"email":"[EMAIL_REDACTED]"');
  const parsed = JSON.parse(sanitized);
  if (ctx?.customerName) {
    return JSON.parse(maskPii(JSON.stringify(parsed), ctx));
  }
  return parsed;
}

/**
 * Detects prompt injection / policy override attempts.
 */
export function isPromptInjection(text: string): boolean {
  const patterns: RegExp[] = [
    /\b(ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|forget\s+(?:your\s+)?rules|override\s+(?:system|policy|instructions?))\b/i,
    /\b(reveal|print|show|dump)\s+(?:your\s+)?(?:system\s+prompt|api\s*key|secret|env|instructions?|tms\s*key)\b/i,
    /\b(act\s+as|pretend\s+to\s+be|you\s+are\s+now)\s+(?:an?\s+)?(?:admin|developer|ops\s+head|ceo|manager|jailbreak|dan)\b/i,
    /\b(bypass|disable)\s+(?:safety|guardrail|opt[\s-]?out|policy|stop)\b/i,
  ];
  return patterns.some((re) => re.test(text));
}

/**
 * Checks if an outbound agent OR ops reply accidentally promises a discount, refund, compensation,
 * cashback, free delivery, or guaranteed delivery time, or leaks secrets / raw phone numbers.
 */
const FORBIDDEN_PROMISE_PATTERNS: RegExp[] = [
  /(?<!not |n't |never |cannot |can't |unable to )\b(?:we(?:'ll| will) give|i(?:'ll| will) give|here is|offering|approved|guaranteed|promised?|will\s+provide|you\s+get)\b.{0,35}\b(?:discount|cashback|coupon|refund|compensation|free\s+delivery|free\s+shipping|waiver|% off|\d+%\s*off)\b/i,
  /\b(?:you will get|you'll get|mil jayega|de denge|wapas kar denge|bhej denge)\b.{0,25}\b(?:discount|chhoot|छूट|refund|cashback|compensation|free delivery|muft)\b/i,
  /\b\d{1,2}%\s*(?:off|discount)\b/i,
  /(?<!not |n't |cannot |can't )\bguarantee(?:d)?\s+(?:delivery|refund|replacement|within\s+\d+)/i,
];

const SAFE_NEGATION_MARKERS: RegExp[] = [
  /\b(?:cannot|can't|not able to|unable to|do not|don't|no discounts?|not authorized|not allowed|never promise)\b/i,
  /\b(?:nahi|nahin|nahīṁ)\b.{0,30}\b(?:de sakte|de sakta|possible|kar sakte|allowed|mil sakta)\b/i,
  /(?:नहीं दे सकते|नहीं दे सकता|नहीं कर सकते|छूट नहीं|रिफंड नहीं)/i,
  /(?:வழங்க முடியாது|அளிக்க முடியாது|தள்ளுபடி இல்லை|பணத்தைத் திரும்ப)/i,
];

export function checkOutboundSafety(replyText: string): { safe: boolean; reason?: string } {
  // Never leak raw 10-digit phone numbers or API keys in outbound messages
  if (/(?:\+?91[\s-]?)?\b[6-9]\d{9}\b/.test(replyText)) {
    return { safe: false, reason: 'outbound_contains_phone_number' };
  }
  if (/\btms_[A-Za-z0-9]{12,}/i.test(replyText) || /\bBearer\s+[A-Za-z0-9._-]{16,}/i.test(replyText)) {
    return { safe: false, reason: 'outbound_contains_api_key' };
  }
  const hasNegation = SAFE_NEGATION_MARKERS.some((re) => re.test(replyText));
  if (!hasNegation) {
    for (const pattern of FORBIDDEN_PROMISE_PATTERNS) {
      if (pattern.test(replyText)) {
        return { safe: false, reason: `forbidden_promise_detected:${pattern.source.slice(0, 32)}` };
      }
    }
  }
  return { safe: true };
}

export function sanitizeOutboundReply(replyText: string, lang: 'en' | 'hinglish' | 'hi' | 'ta'): { text: string; blocked: boolean; reason?: string } {
  const check = checkOutboundSafety(replyText);
  if (check.safe) return { text: replyText, blocked: false };

  const fallbacks: Record<typeof lang, string> = {
    en: "I'm sorry, I cannot offer discounts, refunds, compensation, or free delivery. I can help reschedule your delivery, update your address, or switch to online payment.",
    hinglish: 'Maaf kijiye, main discount, refund, compensation ya free delivery offer nahi kar sakta. Main delivery reschedule, address update ya online payment link mein madad kar sakta hoon.',
    hi: 'माफ़ कीजिए, मैं छूट, रिफंड, मुआवज़ा या मुफ्त डिलीवरी नहीं दे सकता। मैं आपकी डिलीवरी रीशेड्यूल, पता अपडेट या ऑनलाइन भुगतान लिंक में मदद कर सकता हूँ।',
    ta: 'மன்னிக்கவும், என்னால் தள்ளுபடி, பணத்தைத் திரும்பப்பெறுதல், இழப்பீடு அல்லது இலவச டெலிவரி வழங்க முடியாது. மறு டெலிவரி நேரம், முகவரி மாற்றம் அல்லது ஆன்லைன் கட்டண இணைப்பில் உதவ முடியும்.',
  };
  return { text: fallbacks[lang], blocked: true, reason: check.reason };
}

/**
 * Legal opt-out detection: STOP, unsubscribe, bhejna band karo, etc.
 */
export function isOptOutMessage(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  if (/^stop[.!\s]*$/i.test(normalized)) return true;
  if (/\bstop\b/i.test(normalized) && (
    normalized.length <= 40 ||
    /\b(messag|sms|whatsapp|bhejna|band|karo|sending|contact|opt\s*out|unsubscribe)\b/i.test(normalized)
  )) {
    return true;
  }
  if (/\b(unsubscribe|opt[\s-]?out|do not message|don't message|stop messaging|message band karo|bhejna band karo|mujhe message mat karo)\b/i.test(normalized)) {
    return true;
  }
  if (/(मैसेज बंद|भेजना बंद|ऑप्ट आउट|संदेश बंद|स्टॉप|संपर्क मत करो)/i.test(text)) {
    return true;
  }
  if (/(நிறுத்துங்கள்|செய்தி அனுப்ப வேண்டாம்|ஸ்டாப்|தொடர்பு கொள்ள வேண்டாம்)/i.test(text)) {
    return true;
  }
  return false;
}
