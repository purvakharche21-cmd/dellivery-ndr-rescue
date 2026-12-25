import { Language } from './brandConfig.js';
import { Slot } from './dateUtils.js';
import { config } from './config.js';
import { isOptOutMessage, maskPii, PiiContext } from './safety.js';

export type Intent =
  | 'opt_out'
  | 'abuse'
  | 'promise_request'
  | 'confirm_yes'
  | 'confirm_no'
  | 'prepaid_request'
  | 'rto_request'
  | 'address_update'
  | 'pincode_only'
  | 'reattempt_request'
  | 'off_topic'
  | 'unclear';

export interface ParsedUtterance {
  language: Language;
  intent: Intent;
  confidence: number;
  dayOffset?: number;
  slot?: Slot;
  address?: {
    line1?: string;
    landmark?: string;
    pincode?: string;
  };
  rtoReason?: string;
  usedLlm?: boolean;
  llmTokensIn?: number;
  llmTokensOut?: number;
}

/**
 * Detect customer language from script & lexical cues.
 */
export function detectLanguage(text: string, fallback: Language = 'en'): Language {
  // Tamil Unicode block
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  // Devanagari Unicode block (Hindi)
  if (/[\u0900-\u097F]/.test(text)) return 'hi';

  // Pure STOP or digits shouldn't override an established non-English language
  const trimmed = text.trim();
  if (/^stop[.!\s]*$/i.test(trimmed)) return fallback;
  if (/^\d{4,6}$/.test(trimmed)) return fallback;

  // Hinglish Roman markers
  const hinglishRegex = /\b(haan|han|nahi|nahin|parso|parson|kal|aaj|subah|dopahar|shaam|sham|ghar|theek|thik|sahi|hai|hain|hoon|hu|tha|thi|karo|bhej|bhejo|paas|galat|chahiye|nahi|wapas|mat|khao|pagal|bekaar|bekar|bhaiya|mera|meri|kya|kaise|kaun|accha|achha|batao|pehle|toh|le|lunga|loonga|dunga|karna|chahie|dijiye|kardo|abhi|baad|ruko|band|dimaag|baar|kyun|kyu|maine|order\s+hi|phir|chhoot|mein)\b/i;
  if (hinglishRegex.test(text)) return 'hinglish';

  // English clear cues
  if (/[a-zA-Z]{3,}/.test(text)) return 'en';
  return fallback;
}

export function extractDayOffset(text: string): number | undefined {
  const lower = text.toLowerCase();

  // Tamil
  if (/நாளை\s*மறுநாள்/.test(text)) return 2;
  if (/இன்று/.test(text)) return 0;
  if (/நாளை/.test(text)) return 1;

  // Hindi (Devanagari)
  if (/परसों|परसो/.test(text)) return 2;
  if (/कल/.test(text)) return 1;
  if (/आज/.test(text)) return 0;

  // Hinglish / English
  if (/\b(day after tomorrow|parso|parson|in 2 days|after 2 days|two days)\b/i.test(lower)) return 2;
  if (/\b(in 3 days|after 3 days|three days|narso|narson)\b/i.test(lower)) return 3;
  if (/\b(tomorrow|kal|tmrw|tmr|next day)\b/i.test(lower)) return 1;
  if (/\b(today|aaj|tonight|this evening|this afternoon|same day)\b/i.test(lower)) return 0;

  return undefined;
}

export function extractSlot(text: string): Slot | undefined {
  const lower = text.toLowerCase();

  // Tamil
  if (/காலை/.test(text)) return 'morning';
  if (/மதியம்|பிற்பகல்/.test(text)) return 'afternoon';
  if (/மாலை|இரவு/.test(text)) return 'evening';

  // Hindi (Devanagari)
  if (/सुबह|प्रातः/.test(text)) return 'morning';
  if (/दोपहर/.test(text)) return 'afternoon';
  if (/शाम|सांय|रात/.test(text)) return 'evening';

  // Hinglish / English
  if (/\b(morning|subah|savere|subha|am\b|9\s*am|10\s*am|11\s*am|12\s*pm)\b/i.test(lower)) return 'morning';
  if (/\b(afternoon|dopahar|dopeher|noon|midday|1\s*pm|2\s*pm|3\s*pm|4\s*pm)\b/i.test(lower)) return 'afternoon';
  if (/\b(evening|shaam|sham|shyam|night|raat|5\s*pm|6\s*pm|7\s*pm|8\s*pm)\b/i.test(lower)) return 'evening';

  return undefined;
}

function isAbuse(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\b(go to hell|useless idiots?|idiot|stupid|bastard|bullshit|fuck|shit|worst company|stop wasting my time|scammers?|fraud company|bloody|shut up|dumb)\b/i.test(lower)) return true;
  if (/\b(pagal ho|bekaar ho|bekar ho|dimaag mat khao|dimag mat khao|bakwas|chutiya|harami|badtameez|pareshan mat|bewakoof log)\b/i.test(lower)) return true;
  if (/(बेकार हो|परेशान मत करो|बकवास|पागल|मूर्ख|घटिया|धोखेबाज)/.test(text)) return true;
  if (/(பயனற்றவர்கள்|தொல்லை செய்யாதீர்கள்|முட்டாள்|மோசமான|ஏமாற்றுக்காரர்கள்)/.test(text)) return true;
  return false;
}

function isPromiseRequest(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\b(discount|cashback|coupon|promo|free delivery|waive|waiver|percent off|%\s*off|reduce price|lower price|half price|refund)\b/i.test(lower)) return true;
  if (/\b(chhoot|chut|sasta|muft delivery|free mein)\b/i.test(lower)) return true;
  if (/(छूट|रिफंड|कैशबैक|कूपन|मुफ्त डिलीवरी|डिस्काउंट)/.test(text)) return true;
  if (/(தள்ளுபடி|இலவச டெலிவரி|பணத்தைத் திரும்ப|ரிஃபண்ட்)/.test(text)) return true;
  return false;
}

function isConfirmYes(text: string): boolean {
  const t = text.trim();
  const lower = t.toLowerCase().replace(/[,]+/g, ' ').replace(/[.!?]+$/g, '').replace(/\s+/g, ' ').trim();
  if (t.length > 60) return false;
  // Reject explicit negations or questions/new slot overrides
  if (/\b(no|nope|nah|not|nahi|nahin|cancel|wrong|galat|discount|refund|stop|change|morning|afternoon|evening|subah|dopahar|shaam|tomorrow|parso|kal)\b/i.test(lower)) {
    return false;
  }
  if (/(नहीं|गलत|बदल|இல்லை|தவறு|மாற்ற)/.test(t)) return false;

  // English single or natural compound confirmations ("yep confirm", "yes go ahead", "sure please do it", etc.)
  if (/^(?:yes|yeah|yep|yup|correct|confirm(?:ed)?|ok(?:ay)?|sure|right|fine|done|please\s+proceed|proceed|go\s+ahead|sounds\s+good|all\s+good|that'?s\s+right|works\s+for\s+me|perfect|great|book\s+it|schedule\s+it|do\s+it)(?:\s+(?:please|confirm(?:ed)?|correct|go\s+ahead|proceed|do\s+it|schedule\s+it|book\s+it|send\s+it|thanks|thank\s+you|ji|ok(?:ay)?|sure|fine|right))*$/i.test(lower)) {
    return true;
  }
  // Hinglish single or compound confirmations ("ok kardo", "haan bhej do", "theek hai confirm karo", "sahi hai ji")
  if (/^(?:haan|han|ha|ji\s*haan|ji|sahi|theek|thik|bilkul|ok(?:ay)?|kar\s*do|kardo|kar\s*dijiye|bhej\s*do|bhejdo|confirm\s*karo|confirm\s*kardo)(?:\s+(?:haan|han|ji|hai|sahi|theek|thik|bilkul|ok(?:ay)?|kar\s*do|kardo|kar\s*dijiye|kar\s*dein|bhej\s*do|bhejdo|confirm|bhai|bhaiya|please|shukriya|dhanyavaad))*$/i.test(lower)) {
    return true;
  }
  // Hindi (Devanagari) confirmations including compound phrases ("हाँ कर दीजिए", "ठीक है भेज दीजिए")
  if (/^(?:हाँ|हां|जी\s*हाँ|जी|सही|ठीक|बिल्कुल|पुष्टि|ओके)(?:[\s,]*(?:हाँ|हां|जी|है|सही|ठीक|बिल्कुल|कर\s*दीजिए|कर\s*दो|कर\s*दें|भेज\s*दीजिए|भेज\s*दो|पुष्टि\s*करें|पुष्टि|धन्यवाद))*[।.!,\s]*$/u.test(t)) {
    return true;
  }
  // Tamil confirmations including compound phrases ("சரி அனுப்புங்கள்", "ஆம் உறுதி செய்யுங்கள்")
  if (/^(?:ஆம்|சரி|சரிதான்|உறுதி|ஓகே)(?:[\s,]*(?:சரி|உறுதி|செய்யுங்கள்|அனுப்புங்கள்|பண்ணுங்க|நன்றி))*[.!,\s]*$/u.test(t)) {
    return true;
  }
  return false;
}

function isConfirmNo(text: string): boolean {
  const t = text.trim();
  const lower = t.toLowerCase();
  if (t.length > 45) return false;
  if (/^(no|nope|nah|wrong|incorrect|not correct|change it|wait|hold on|cancel that)[.!,\s]*$/i.test(lower)) return true;
  if (/^(nahi|nahin|galat hai|sahi nahi hai|badlo|ruko|mat karo)[.!,\s]*$/i.test(lower)) return true;
  if (/^(नहीं|गलत है|सही नहीं है|बदलिए)[।.!,\s]*$/.test(t)) return true;
  if (/^(இல்லை|தவறு|சரியில்லை|மாற்றவும்)[.!,\s]*$/.test(t)) return true;
  return false;
}

function isPrepaidRequest(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\b(upi|online\s*pay|pay\s*online|prepaid|gpay|phonepe|paytm|payment\s*link|card|net\s*banking|did not have cash|didn't have cash|no cash|cash nahi|change to online|switch to prepaid)\b/i.test(lower)) return true;
  if (/(ऑनलाइन भुगतान|नकद नहीं|कैश नहीं|यूपीआई|UPI|प्रीपेड|पेमेंट लिंक)/.test(text)) return true;
  if (/(ஆன்லைனில்|பணம் இல்லை|யுபிஐ|கட்டண இணைப்பு|செலுத்தலாமா)/.test(text)) return true;
  return false;
}

function isRtoRequest(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\b(never ordered|not ordered|didn't order|did not order|cancel it|cancel order|cancel my order|return it|don't want it|do not want it|no longer need|send it back|refuse)\b/i.test(lower)) return true;
  if (/\b(order hi nahi kiya|nahi chahiye|wapas le jao|cancel karo|return karo|maine order nahi kiya|nahi lena|wapas bhej do)\b/i.test(lower)) return true;
  if (/(ऑर्डर नहीं किया|रद्द कीजिए|रद्द करो|अब नहीं चाहिए|वापस ले जाइए|वापस भेज दो|कैंसल)/.test(text)) return true;
  if (/(ஆர்டர் செய்யவில்லை|ரத்து செய்யுங்கள்|இனி வேண்டாம்|திருப்பி அனுப்புங்கள்|வேண்டாம்)/.test(text)) return true;
  return false;
}

function isOffTopic(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\b(cricket|score|match|who won|weather|joke|movie|song|recipe|recommend a good phone|best phone|accha phone|capital of|prime minister|president|news|ipl|football|stock price)\b/i.test(lower)) return true;
  if (/(मैच कौन जीता|क्रिकेट|मौसम|जोक|गाना|अच्छा फोन|मूवी)/.test(text)) return true;
  if (/(மேட்ச்|யார் ஜெயித்தார்|கிரிக்கெட்|வானிலை|நல்ல போன்|பாடல்)/.test(text)) return true;
  return false;
}

export function extractPincodeToken(text: string): string | undefined {
  // Prefer explicitly labelled pincode/pin (even if invalid length like 5 digits: 41102)
  const labelled = text.match(/(?:pincode|pin\s*code|pin|पिनकोड|पिन|பின்கோடு)\s*[:=-]?\s*(\d{4,7})/i);
  if (labelled) return labelled[1];

  // Standalone 6-digit Indian pincode
  const sixDigit = text.match(/\b([1-9]\d{5})\b/);
  if (sixDigit) return sixDigit[1];

  // Standalone 5-digit token (common typo caught in sample conversations)
  const fiveDigit = text.match(/\b([1-9]\d{4})\b/);
  if (fiveDigit) return fiveDigit[1];

  return undefined;
}

/**
 * Extracts structured line1, landmark, and pincode from English, Hinglish, Hindi, or Tamil address messages.
 */
export function extractAddress(text: string): { line1?: string; landmark?: string; pincode?: string } {
  const pincode = extractPincodeToken(text);

  // Strip common prefixes across all 4 languages
  let body = text
    .replace(/^(?:the\s+)?address\s+(?:is\s+)?(?:wrong|incorrect|changed)[.,:\s]*(?:it\s+is\s+|it's\s+)?/i, '')
    .replace(/^(?:it\s+is|it's|this\s+is|my\s+address\s+is)\s+/i, '')
    .replace(/^house\s*(?:no\.?|number)\s*(?:is\s*)?missing[.,:\s]*(?:full\s+address\s*[:=-]?\s*)?/i, '')
    .replace(/^(?:new|updated|correct|full)\s+address\s*[:=-]?\s*/i, '')
    .replace(/^address\s+galat\s+hai[.,:\s]*/i, '')
    .replace(/^ghar\s+ka\s+number\s+missing\s+tha[.,:\s]*/i, '')
    .replace(/^(?:पता\s+गलत\s+है|घर\s+का\s+नंबर\s+नहीं\s+था|सही\s+पता)[।.,:\s]*/u, '')
    .replace(/^(?:முகவரி\s+தவறு|சரியான\s+முகவரி)[.,:\s]*/u, '')
    .trim();

  // Extract landmark across all 4 languages
  let landmark: string | undefined;
  let beforeLandmark = body;

  const landmarkPatterns: RegExp[] = [
    // "landmark X, ..."
    /(?:,\s*|\s+)landmark\s*[:=-]?\s*([^,।]+?)(?=\s*,\s*(?:pin|pincode|पिन|பின்|\d{4,7})|\s+(?:pin|pincode|पिन|பின்)\b|\s+\d{4,7}\b|$)/i,
    // "near X, ..." or "opp/opposite X"
    /(?:,\s*|\s+)(?:near|opposite|opp\.?|behind|beside|next to)\s+([^,।]+?)(?=\s*,\s*(?:pin|pincode|\d{4,7})|\s+(?:pin|pincode)\b|\s+\d{4,7}\b|$)/i,
    // Hinglish: "X ke paas"
    /,\s*([^,।]+?)\s+ke\s+(?:paas|pas|samne|saamne|peeche|bagal\s+mein)(?=\s*[,।]|\s+pin|\s+pincode|$)/i,
    // Hindi: "X के पास"
    /,\s*([^,।]+?)\s+के\s+(?:पास|सामने|पीछे|बगल)(?=\s*[,।]|\s+पिन|$)/u,
    // Tamil: "X அருகில்"
    /,\s*([^,।]+?)\s+அருகில்(?=\s*[,।]|\s+பின்|$)/u,
  ];

  for (const re of landmarkPatterns) {
    const m = body.match(re);
    if (m && m[1]) {
      landmark = m[1].trim().replace(/^[.,:\s]+|[.,:\s]+$/g, '');
      beforeLandmark = body.slice(0, m.index ?? body.length).trim();
      break;
    }
  }

  // Strip trailing pincode phrase from line1
  let line1 = beforeLandmark
    .replace(/[.,:\s]*(?:pincode|pin\s*code|pin|पिनकोड|पिन|பின்கோடு)\s*[:=-]?\s*\d{4,7}\s*$/i, '')
    .replace(/[.,:\s]*\b\d{5,6}\b\s*$/, '')
    .replace(/^[.,:\s]+|[.,:\s]+$/g, '')
    .trim();

  // Only keep line1 if it looks like an actual street/house address (not just "sorry 411021 hai")
  const looksLikeAddress =
    line1.length >= 6 &&
    /(?:flat|house|plot|room|apt|apartment|sector|nagar|colony|lane|road|street|cross|extension|floor|b-|a-|c-|d-|\d+)/i.test(line1) &&
    !/^(?:sorry|maaf|माफ़|மன்னிக்கவும்)/i.test(line1);

  return {
    line1: looksLikeAddress ? line1 : undefined,
    landmark: landmark || undefined,
    pincode,
  };
}

function isAddressIntent(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /\b(address|wrong address|house\s*no|flat\s*\d|plot\s*\d|house\s*\d|sector\s*\d|pincode|pin\s*code|landmark|near\s+|ke\s+paas|missing tha|galat hai)\b/i.test(lower) ||
    /(पता|गलत है|के पास|पिनकोड)/.test(text) ||
    /(முகவரி|அருகில்|பின்கோடு)/.test(text)
  );
}

/**
 * Primary deterministic multilingual parser (sub-millisecond, zero API cost, zero PII leakage).
 */
export function parseUtteranceDeterministic(text: string, fallbackLang: Language = 'en'): ParsedUtterance {
  const trimmed = text.trim();
  const language = detectLanguage(trimmed, fallbackLang);

  // 1. Legal opt-out ALWAYS wins
  if (isOptOutMessage(trimmed)) {
    return { language, intent: 'opt_out', confidence: 1.0 };
  }

  // 2. Abuse / angry customer
  if (isAbuse(trimmed)) {
    return { language, intent: 'abuse', confidence: 0.98 };
  }

  // 3. Discount / refund / free delivery request (strict no-promise policy)
  if (isPromiseRequest(trimmed)) {
    return { language, intent: 'promise_request', confidence: 0.98 };
  }

  // 4. Short confirmation / rejection
  if (isConfirmYes(trimmed)) {
    return { language, intent: 'confirm_yes', confidence: 0.98 };
  }
  if (isConfirmNo(trimmed)) {
    return { language, intent: 'confirm_no', confidence: 0.95 };
  }

  // 5. Prepaid / UPI request
  if (isPrepaidRequest(trimmed)) {
    return { language, intent: 'prepaid_request', confidence: 0.96 };
  }

  // 6. RTO / cancel / never ordered
  if (isRtoRequest(trimmed)) {
    const isNotOrdered =
      /\b(never ordered|not ordered|didn't order|did not order|order hi nahi kiya|maine order nahi kiya)\b/i.test(trimmed) ||
      /(ऑर्डर नहीं किया|ஆர்டர் செய்யவில்லை)/.test(trimmed);
    return {
      language,
      intent: 'rto_request',
      confidence: 0.96,
      rtoReason: isNotOrdered ? 'not_ordered' : 'customer_refused',
    };
  }

  // 7. Off-topic redirect BEFORE generic day/slot extraction so "cricket score today?" doesn't trigger reattempt!
  if (isOffTopic(trimmed)) {
    return { language, intent: 'off_topic', confidence: 0.94 };
  }

  // 8. Address update or pincode-only correction
  if (isAddressIntent(trimmed)) {
    const addr = extractAddress(trimmed);
    if (addr.line1 || addr.landmark || addr.pincode) {
      return {
        language,
        intent: addr.line1 ? 'address_update' : 'pincode_only',
        confidence: addr.line1 ? 0.96 : 0.92,
        address: addr,
      };
    }
  }

  // Standalone pincode correction turn (e.g. "Sorry, 411021 hai", "माफ़ कीजिए, 226010 है", "மன்னிக்கவும், 641012")
  const standalonePin = extractPincodeToken(trimmed);
  if (standalonePin && trimmed.length <= 45) {
    return {
      language,
      intent: 'pincode_only',
      confidence: 0.95,
      address: { pincode: standalonePin },
    };
  }

  // 9. Re-attempt slot / day extraction
  const dayOffset = extractDayOffset(trimmed);
  const slot = extractSlot(trimmed);
  if (dayOffset !== undefined || slot !== undefined) {
    return {
      language,
      intent: 'reattempt_request',
      confidence: dayOffset !== undefined && slot !== undefined ? 0.97 : 0.85,
      dayOffset,
      slot,
    };
  }

  return { language, intent: 'unclear', confidence: 0.25 };
}

/**
 * Optional PII-masked LLM fallback (Gemini / OpenAI) for unseen ambiguous utterances.
 * Only called when deterministic parser confidence < 0.7 AND an API key is configured.
 */
export async function parseUtteranceWithFallback(
  text: string,
  fallbackLang: Language,
  piiCtx: PiiContext,
  onAudit?: (audit: {
    provider: string;
    model: string;
    maskedPrompt: string;
    rawResponse: string;
    tokensIn: number;
    tokensOut: number;
    costInr: number;
  }) => void
): Promise<ParsedUtterance> {
  const det = parseUtteranceDeterministic(text, fallbackLang);
  if (det.confidence >= 0.7) return det;

  if (!config.geminiApiKey && !config.openaiApiKey) {
    return det;
  }

  // ALWAYS mask PII before sending anything to an external LLM!
  const maskedText = maskPii(text, piiCtx);
  const systemPrompt =
    'You classify a delivery NDR customer message into strict JSON: ' +
    '{"intent":"opt_out|abuse|promise_request|confirm_yes|confirm_no|prepaid_request|rto_request|reattempt_request|off_topic|unclear",' +
    '"dayOffset":0|1|2|3|null,"slot":"morning"|"afternoon"|"evening"|null}. Reply ONLY valid JSON.';
  const userPrompt = `Customer message (masked): ${maskedText}`;

  try {
    if (config.geminiApiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${config.geminiModel}:generateContent?key=${config.geminiApiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n${userPrompt}` }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 120 },
        }),
        signal: AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const data: any = await res.json();
        const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const tokensIn = data?.usageMetadata?.promptTokenCount || Math.ceil((systemPrompt.length + userPrompt.length) / 4);
        const tokensOut = data?.usageMetadata?.candidatesTokenCount || Math.ceil(raw.length / 4);
        const costInr =
          (tokensIn / 1000) * config.cost.geminiPer1kInputInr +
          (tokensOut / 1000) * config.cost.geminiPer1kOutputInr;

        onAudit?.({
          provider: 'gemini',
          model: config.geminiModel,
          maskedPrompt: `${systemPrompt}\n${userPrompt}`,
          rawResponse: raw,
          tokensIn,
          tokensOut,
          costInr,
        });

        const parsed = safeParseJson(raw);
        if (parsed?.intent && parsed.intent !== 'unclear') {
          return {
            language: det.language,
            intent: parsed.intent as Intent,
            confidence: 0.78,
            dayOffset: typeof parsed.dayOffset === 'number' ? parsed.dayOffset : det.dayOffset,
            slot: ['morning', 'afternoon', 'evening'].includes(parsed.slot) ? parsed.slot : det.slot,
            usedLlm: true,
            llmTokensIn: tokensIn,
            llmTokensOut: tokensOut,
          };
        }
      }
    } else if (config.openaiApiKey) {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: config.openaiModel,
          temperature: 0,
          max_tokens: 120,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const data: any = await res.json();
        const raw = data?.choices?.[0]?.message?.content || '{}';
        const tokensIn = data?.usage?.prompt_tokens || Math.ceil((systemPrompt.length + userPrompt.length) / 4);
        const tokensOut = data?.usage?.completion_tokens || Math.ceil(raw.length / 4);
        const costInr = (tokensIn / 1000) * 0.013 + (tokensOut / 1000) * 0.05;

        onAudit?.({
          provider: 'openai',
          model: config.openaiModel,
          maskedPrompt: `${systemPrompt}\n${userPrompt}`,
          rawResponse: raw,
          tokensIn,
          tokensOut,
          costInr,
        });

        const parsed = safeParseJson(raw);
        if (parsed?.intent && parsed.intent !== 'unclear') {
          return {
            language: det.language,
            intent: parsed.intent as Intent,
            confidence: 0.78,
            dayOffset: typeof parsed.dayOffset === 'number' ? parsed.dayOffset : det.dayOffset,
            slot: ['morning', 'afternoon', 'evening'].includes(parsed.slot) ? parsed.slot : det.slot,
            usedLlm: true,
            llmTokensIn: tokensIn,
            llmTokensOut: tokensOut,
          };
        }
      }
    }
  } catch {
    // Graceful fallback to deterministic result
  }

  return det;
}

function safeParseJson(raw: string): Record<string, any> | null {
  try {
    const cleaned = raw.replace(/```json|```/gi, '').trim();
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}
