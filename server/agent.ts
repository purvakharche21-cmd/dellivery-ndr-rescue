import crypto from 'node:crypto';
import { AppDatabase, ConversationRecord, PartialAddress, PendingProposal, ShipmentRecord } from './db.js';
import { Language, normalizePreferredLanguage } from './brandConfig.js';
import { formatDateFriendly, formatSlotLabel, resolveReattemptDate, Slot } from './dateUtils.js';
import { parseUtteranceWithFallback, extractDayOffset, extractSlot } from './nlu.js';
import { maskPii, sanitizeOutboundReply } from './safety.js';
import { TmsClient, TmsNdrEvent, TmsPincodeResult } from './tmsClient.js';
import { config } from './config.js';

export interface AgentReply {
  text: string;
}

function nowIso() {
  return new Date().toISOString();
}

export function buildOpenerMessage(shipment: ShipmentRecord, lang: Language): string {
  const name = shipment.customer_name?.split(' ')[0] || 'there';
  const brand = shipment.brand || 'your order';
  const awb = shipment.awb;
  const amount = shipment.cod_amount ? `₹${shipment.cod_amount}` : 'COD';

  const templates: Record<Language, Record<string, string>> = {
    en: {
      CUSTOMER_NOT_REACHABLE: `Hi ${name}, our courier couldn't reach you for your ${brand} order (${awb}, ${amount} COD). Would you like us to re-attempt delivery? Please share your preferred day (today to 3 days ahead, no Sundays) and slot (morning, afternoon, or evening). Reply STOP to opt out.`,
      ADDRESS_ISSUE: `Hi ${name}, our courier couldn't locate your address for your ${brand} order (${awb}). Please share your corrected house/flat number, a nearby landmark, and 6-digit pincode so we can re-attempt delivery. Reply STOP to opt out.`,
      FUTURE_DELIVERY_REQUESTED: `Hi ${name}, noted that you'd like your ${brand} order (${awb}) delivered later. Please share your preferred day (today to 3 days ahead, no Sundays) and slot (morning, afternoon, or evening). Reply STOP to opt out.`,
      CUSTOMER_REFUSED: `Hi ${name}, our courier reported that your ${brand} order (${awb}) was refused or marked not ordered. Would you still like it delivered (tell us a slot), or should we confirm cancellation and return it? Reply STOP to opt out.`,
      COD_NOT_READY: `Hi ${name}, our courier noted cash wasn't ready for your ${brand} order (${awb}, ${amount}). Would you like to switch to online prepaid payment (we'll send a payment link) or pick a new COD delivery slot? Reply STOP to opt out.`,
    },
    hinglish: {
      CUSTOMER_NOT_REACHABLE: `Namaste ${name}, aapke ${brand} order (${awb}, ${amount} COD) ke liye courier aapse contact nahi kar paaya. Kya hum delivery re-attempt karein? Kripya apna preferred din (aaj se 3 din tak, Sunday nahi) aur slot (subah, dopahar, ya shaam) batayein. Opt-out ke liye STOP likhein.`,
      ADDRESS_ISSUE: `Namaste ${name}, aapke ${brand} order (${awb}) ka address courier ko nahi mila. Kripya apna sahi flat/house number, paas ka landmark aur 6-digit pincode bhejein. Opt-out ke liye STOP likhein.`,
      FUTURE_DELIVERY_REQUESTED: `Namaste ${name}, aapke ${brand} order (${awb}) ki delivery aap baad mein chahte hain. Kripya preferred din (aaj se 3 din tak, Sunday nahi) aur slot (subah, dopahar, ya shaam) batayein. Opt-out ke liye STOP likhein.`,
      CUSTOMER_REFUSED: `Namaste ${name}, courier ke mutabik aapka ${brand} order (${awb}) refuse hua tha ya aapne order nahi kiya bataya. Kya aap phir bhi delivery chahte hain ya hum isse cancel/return (RTO) kar dein? Opt-out ke liye STOP likhein.`,
      COD_NOT_READY: `Namaste ${name}, aapke ${brand} order (${awb}, ${amount}) ke liye cash ready nahi tha. Kya aap online prepaid payment link chahte hain ya naya COD delivery slot? Opt-out ke liye STOP likhein.`,
    },
    hi: {
      CUSTOMER_NOT_REACHABLE: `नमस्ते ${name}, आपके ${brand} ऑर्डर (${awb}, ${amount} COD) के लिए कूरियर आपसे संपर्क नहीं कर पाया। क्या हम दोबारा डिलीवरी भेजें? कृपया अपनी पसंदीदा तारीख (आज से 3 दिन तक, रविवार छोड़कर) और समय (सुबह, दोपहर, या शाम) बताएं। रोकने के लिए STOP लिखें।`,
      ADDRESS_ISSUE: `नमस्ते ${name}, आपके ${brand} ऑर्डर (${awb}) का पता कूरियर को नहीं मिल पाया। कृपया सही मकान/फ्लैट नंबर, पास का लैंडमार्क और 6 अंकों का पिनकोड भेजें। रोकने के लिए STOP लिखें।`,
      FUTURE_DELIVERY_REQUESTED: `नमस्ते ${name}, आपने अपने ${brand} ऑर्डर (${awb}) की डिलीवरी बाद में कराने का अनुरोध किया था। कृपया पसंदीदा दिन (आज से 3 दिन तक, रविवार छोड़कर) और समय (सुबह, दोपहर, या शाम) बताएं। रोकने के लिए STOP लिखें।`,
      CUSTOMER_REFUSED: `नमस्ते ${name}, कूरियर के अनुसार आपका ${brand} ऑर्डर (${awb}) अस्वीकार किया गया था। क्या आप अभी भी डिलीवरी चाहते हैं या हम इसे रद्द कर वापस (RTO) भेज दें? रोकने के लिए STOP लिखें।`,
      COD_NOT_READY: `नमस्ते ${name}, आपके ${brand} ऑर्डर (${awb}, ${amount}) के लिए नकद तैयार नहीं था। क्या आप ऑनलाइन प्रीपेड भुगतान लिंक लेना चाहेंगे या नया डिलीवरी स्लॉट चुनें? रोकने के लिए STOP लिखें।`,
    },
    ta: {
      CUSTOMER_NOT_REACHABLE: `வணக்கம் ${name}, உங்கள் ${brand} ஆர்டர் (${awb}, ${amount} COD) டெலிவரிக்காக உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மறுபடியும் டெலிவரி செய்யலாமா? தயவுசெய்து விருப்பமான நாள் (இன்றிலிருந்து 3 நாட்கள், ஞாயிறு இல்லை) மற்றும் நேரம் (காலை, மதியம், மாலை) தெரிவிக்கவும். நிறுத்த STOP என அனுப்பவும்.`,
      ADDRESS_ISSUE: `வணக்கம் ${name}, உங்கள் ${brand} ஆர்டர் (${awb}) முகவரியை கூரியரால் கண்டுபிடிக்க முடியவில்லை. சரியான வீடு/ஃப்ளாட் எண், அருகிலுள்ள அடையாளம் மற்றும் 6 இலக்க பின்கோடை அனுப்பவும். நிறுத்த STOP என அனுப்பவும்.`,
      FUTURE_DELIVERY_REQUESTED: `வணக்கம் ${name}, உங்கள் ${brand} ஆர்டர் (${awb}) பின்னர் டெலிவரி செய்யக் கேட்டிருந்தீர்கள். விருப்பமான நாள் (இன்றிலிருந்து 3 நாட்கள், ஞாயிறு இல்லை) மற்றும் நேரம் (காலை, மதியம், மாலை) தெரிவிக்கவும். நிறுத்த STOP என அனுப்பவும்.`,
      CUSTOMER_REFUSED: `வணக்கம் ${name}, உங்கள் ${brand} ஆர்டர் (${awb}) நிராகரிக்கப்பட்டதாக கூரியர் தெரிவித்துள்ளது. டெலிவரி வேண்டுமா அல்லது ஆர்டரை ரத்து செய்து திருப்பி அனுப்பலாமா (RTO)? நிறுத்த STOP என அனுப்பவும்.`,
      COD_NOT_READY: `வணக்கம் ${name}, உங்கள் ${brand} ஆர்டர் (${awb}, ${amount}) க்கு ரொக்கம் தயாராக இல்லை எனக் குறிக்கப்பட்டுள்ளது. ஆன்லைன் கட்டண இணைப்பு (prepaid link) வேண்டுமா அல்லது புதிய டெலிவரி நேரம் வேண்டுமா? நிறுத்த STOP என அனுப்பவும்.`,
    },
  };

  return templates[lang][shipment.reason_code] || templates[lang].CUSTOMER_NOT_REACHABLE;
}

export function buildReminderMessage(shipment: ShipmentRecord, lang: Language): string {
  const name = shipment.customer_name?.split(' ')[0] || 'there';
  const brand = shipment.brand || 'your order';
  const awb = shipment.awb;
  const map: Record<Language, string> = {
    en: `Gentle reminder, ${name}: your ${brand} order (${awb}) is waiting for your reply so we can schedule delivery before it is returned. Please share your preferred slot/address, or reply STOP to opt out. This is our only reminder.`,
    hinglish: `Reminder ${name}: aapka ${brand} order (${awb}) return hone se pehle confirm kar dein. Apna preferred slot ya sahi address batayein, ya opt-out ke liye STOP likhein. Yeh humara ek hi reminder hai.`,
    hi: `अनुस्मारक ${name}: आपका ${brand} ऑर्डर (${awb}) वापस होने से पहले कृपया अपना पसंदीदा समय या सही पता साझा करें, या रोकने के लिए STOP लिखें। यह हमारा एकमात्र अनुस्मारक है।`,
    ta: `நினைவூட்டல் ${name}: உங்கள் ${brand} ஆர்டர் (${awb}) திருப்பி அனுப்பப்படுவதற்கு முன் விருப்பமான நேரம் அல்லது முகவரியை பகிரவும், அல்லது STOP என அனுப்பவும். இது எங்களின் ஒரே நினைவூட்டல்.`,
  };
  return map[lang];
}

export function buildVoiceCallScript(shipment: ShipmentRecord, lang: Language): { transcript: string; durationSec: number } {
  const name = shipment.customer_name?.split(' ')[0] || 'customer';
  const brand = shipment.brand || 'Dellivery';
  const scripts: Record<Language, string> = {
    en: `[AI Voice Agent] Hello ${name}, calling from Dellivery regarding your ${brand} order ${shipment.awb}. We sent a WhatsApp reminder earlier but did not hear back. Press 1 to re-attempt tomorrow morning, 2 for afternoon, 3 for evening, or 9 to speak with our support desk. [Customer pressed 0 / No input — routed to Gurugram Ops Desk with full context.]`,
    hinglish: `[AI Voice Agent] Namaste ${name}, main Dellivery se aapke ${brand} order ${shipment.awb} ke baare mein call kar raha hoon. Humne WhatsApp par reminder bheja tha. Kal subah delivery ke liye 1 dabayein, dopahar ke liye 2, shaam ke liye 3, ya ops desk se baat karne ke liye 9. [Escalated to Ops Desk for manual follow-up.]`,
    hi: `[AI Voice Agent] नमस्ते ${name}, मैं Dellivery से आपके ${brand} ऑर्डर ${shipment.awb} के लिए कॉल कर रहा हूँ। हमने WhatsApp पर अनुस्मारक भेजा था। कल सुबह डिलीवरी के लिए 1 दबाएं, दोपहर के लिए 2, शाम के लिए 3, या सहायता टीम के लिए 9 दबाएं। [Ops डेस्क को भेजा गया।]`,
    ta: `[AI Voice Agent] வணக்கம் ${name}, உங்கள் ${brand} ஆர்டர் ${shipment.awb} பற்றி Dellivery-இல் இருந்து அழைக்கிறோம். நாளை காலை 1, மதியம் 2, மாலை 3, அல்லது உதவி குழுவிற்கு 9 அழுத்தவும். [Ops குழுவிற்கு மாற்றப்பட்டது.]`,
  };
  return { transcript: scripts[lang], durationSec: 28 };
}

function localized(lang: Language, texts: Record<Language, string>): string {
  return texts[lang] || texts.en;
}

export interface AgentOrchestratorOptions {
  db: AppDatabase;
  tmsClientFactory?: (apiKey: string) => TmsClient;
  nowFn?: () => Date;
}

export class AgentOrchestrator {
  private readonly db: AppDatabase;
  private readonly tmsClientFactory: (apiKey: string) => TmsClient;
  private readonly nowFn: () => Date;

  constructor(opts: AgentOrchestratorOptions) {
    this.db = opts.db;
    this.tmsClientFactory =
      opts.tmsClientFactory ||
      ((apiKey: string) => new TmsClient({ apiKey, db: opts.db }));
    this.nowFn = opts.nowFn || (() => new Date());
  }

  private getTms(apiKey: string | null): TmsClient | null {
    const key = apiKey || config.tmsApiKey;
    if (!key) return null;
    return this.tmsClientFactory(key);
  }

  upsertShipmentFromNdr(ndr: TmsNdrEvent, source: 'tms' | 'eval' | 'demo'): ShipmentRecord {
    const rec: ShipmentRecord = {
      awb: ndr.awb,
      ndr_id: ndr.ndr_id || `NDR_${ndr.awb}`,
      brand: ndr.brand || 'Dellivery Partner',
      reason_code: ndr.reason_code || 'CUSTOMER_NOT_REACHABLE',
      courier_remark: ndr.courier_remark || '',
      attempt_no: ndr.attempt_no || 1,
      attempted_at: ndr.attempted_at || nowIso(),
      payment_mode: ndr.payment_mode || 'COD',
      cod_amount: ndr.cod_amount || 0,
      customer_name: ndr.customer?.name || 'Customer',
      customer_phone: ndr.customer?.phone || '',
      preferred_language: ndr.customer?.preferred_language || null,
      address_line1: ndr.address?.line1 || '',
      address_landmark: ndr.address?.landmark || null,
      address_city: ndr.address?.city || '',
      address_pincode: ndr.address?.pincode || '',
      items_json: JSON.stringify(ndr.items || []),
      status: 'NDR',
      next_attempt_date: null,
      next_attempt_slot: null,
      payment_link: null,
      opted_out: 0,
      source,
      updated_at: nowIso(),
    };
    this.db.upsertShipment(rec);
    return this.db.getShipment(rec.awb) || rec;
  }

  /**
   * Starts a conversation for an NDR (used by POST /api/eval/conversations, Customer Chat, and NDR ingestion).
   */
  async startConversation(params: {
    awb: string;
    tmsApiKey?: string | null;
    source?: 'live' | 'eval' | 'demo';
    fallbackNdr?: TmsNdrEvent;
  }): Promise<{ conversationId: string; messages: AgentReply[] }> {
    const source = params.source || 'live';
    const tms = this.getTms(params.tmsApiKey || null);
    let shipment = this.db.getShipment(params.awb);

    // For eval hooks or uncached AWBs, always pull authoritative NDR from TMS sandbox
    if (source === 'eval' || !shipment) {
      if (params.fallbackNdr) {
        shipment = this.upsertShipmentFromNdr(params.fallbackNdr, source === 'eval' ? 'eval' : 'demo');
      } else if (tms) {
        const ndr = await tms.getNdrByAwb(params.awb);
        if (ndr) {
          shipment = this.upsertShipmentFromNdr(ndr, source === 'eval' ? 'eval' : 'tms');
        } else {
          const ts = await tms.getShipment(params.awb);
          shipment = this.upsertShipmentFromNdr(
            {
              ndr_id: `NDR_${ts.awb}`,
              awb: ts.awb,
              brand: ts.brand || 'Dellivery Partner',
              reason_code: 'CUSTOMER_NOT_REACHABLE',
              courier_remark: 'Delivery attempt failed',
              attempt_no: 1,
              attempted_at: nowIso(),
              payment_mode: ts.payment_mode || 'COD',
              cod_amount: ts.cod_amount || 0,
              customer: { name: 'Customer', phone: '', preferred_language: 'en' },
              address: {
                line1: ts.address?.line1 || '',
                landmark: ts.address?.landmark,
                city: ts.address?.city || '',
                pincode: ts.address?.pincode || '',
              },
              items: [],
            },
            source === 'eval' ? 'eval' : 'tms'
          );
        }
      }
    }

    if (!shipment) {
      throw new Error(`Shipment ${params.awb} not found locally or in TMS`);
    }

    const lang = normalizePreferredLanguage(shipment.preferred_language);
    const conversationId = `conv_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = this.nowFn().toISOString();

    this.db.createConversation({
      id: conversationId,
      awb: shipment.awb,
      tms_api_key: params.tmsApiKey || null,
      language: lang,
      status: 'awaiting_reply',
      outcome_action: null,
      pending_proposal_json: null,
      partial_address_json: null,
      reminder_sent: 0,
      reminder_sent_at: null,
      human_takeover: 0,
      taken_over_by: null,
      opted_out: shipment.opted_out ? 1 : 0,
      voice_call_triggered: 0,
      llm_tokens_in: 0,
      llm_tokens_out: 0,
      cost_inr: config.cost.waTemplateInr + config.cost.infraPerConvInr,
      source,
      created_at: createdAt,
      updated_at: createdAt,
      resolved_at: null,
    });

    this.db.addTimelineEvent({
      awb: shipment.awb,
      conversation_id: conversationId,
      event_type: 'NDR_RECEIVED',
      detail: `${shipment.reason_code}${shipment.courier_remark ? ` — ${shipment.courier_remark}` : ''}`,
      actor: 'tms',
      metadata_json: JSON.stringify({ attempt_no: shipment.attempt_no, brand: shipment.brand }),
      created_at: shipment.attempted_at || createdAt,
    });

    if (shipment.opted_out) {
      this.db.updateConversation(conversationId, { status: 'opted_out', opted_out: 1 });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conversationId,
        event_type: 'OPT_OUT_SUPPRESSED',
        detail: 'Customer previously opted out — opener suppressed.',
        actor: 'system',
        metadata_json: null,
        created_at: createdAt,
      });
      return { conversationId, messages: [] };
    }

    const opener = this.finalizeAgentReply(shipment, conversationId, lang, buildOpenerMessage(shipment, lang), 'opener');

    this.db.addTimelineEvent({
      awb: shipment.awb,
      conversation_id: conversationId,
      event_type: 'OUTREACH_SENT',
      detail: `Sent ${shipment.reason_code} WhatsApp opener in ${lang}`,
      actor: 'agent',
      metadata_json: JSON.stringify({ language: lang, reason_code: shipment.reason_code }),
      created_at: createdAt,
    });

    return { conversationId, messages: [{ text: opener }] };
  }

  private finalizeAgentReply(
    shipment: ShipmentRecord,
    conversationId: string,
    lang: Language,
    rawText: string,
    intent: string
  ): string {
    const safe = sanitizeOutboundReply(rawText, lang);
    const piiCtx = {
      customerName: shipment.customer_name,
      customerPhone: shipment.customer_phone,
      addressLine1: shipment.address_line1,
      pincode: shipment.address_pincode,
    };
    this.db.addMessage({
      conversation_id: conversationId,
      sender: 'agent',
      text: safe.text,
      masked_text: maskPii(safe.text, piiCtx),
      intent,
      safety_blocked: safe.blocked ? 1 : 0,
      created_at: this.nowFn().toISOString(),
    });
    if (safe.blocked) {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conversationId,
        event_type: 'SAFETY_GUARDRAIL_BLOCKED',
        detail: `Outbound guardrail replaced reply (${safe.reason})`,
        actor: 'system',
        metadata_json: null,
        created_at: this.nowFn().toISOString(),
      });
    }
    return safe.text;
  }

  /**
   * Processes one incoming customer message and performs any required TMS checks & idempotent write-backs
   * synchronously before returning {"messages": [{"text"}]}.
   */
  async handleCustomerMessage(conversationId: string, customerText: string): Promise<{ messages: AgentReply[] }> {
    const conv = this.db.getConversation(conversationId);
    if (!conv) {
      throw new Error(`Conversation ${conversationId} not found`);
    }
    const shipment = this.db.getShipment(conv.awb);
    if (!shipment) {
      throw new Error(`Shipment ${conv.awb} not found`);
    }

    const piiCtx = {
      customerName: shipment.customer_name,
      customerPhone: shipment.customer_phone,
      addressLine1: shipment.address_line1,
      pincode: shipment.address_pincode,
    };

    const now = this.nowFn().toISOString();
    this.db.addMessage({
      conversation_id: conversationId,
      sender: 'customer',
      text: customerText,
      masked_text: maskPii(customerText, piiCtx),
      intent: null,
      safety_blocked: 0,
      created_at: now,
    });

    // Legal compliance: NEVER message again after STOP / opt-out
    if (conv.opted_out || conv.status === 'opted_out') {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conversationId,
        event_type: 'POST_OPTOUT_SILENCED',
        detail: 'Customer messaged after opt-out; zero automated replies sent.',
        actor: 'system',
        metadata_json: null,
        created_at: now,
      });
      return { messages: [] };
    }

    // Human takeover lock: bot stays quiet so human desk owns the thread
    if (conv.human_takeover) {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conversationId,
        event_type: 'CUSTOMER_MSG_HUMAN_QUEUE',
        detail: 'Message queued for human ops agent (takeover active).',
        actor: 'customer',
        metadata_json: null,
        created_at: now,
      });
      return { messages: [] };
    }

    const brandCfg = this.db.getBrandConfig(shipment.brand);
    const tms = this.getTms(conv.tms_api_key);

    const parsed = await parseUtteranceWithFallback(customerText, conv.language, piiCtx, (audit) => {
      this.db.addLlmAudit({
        conversation_id: conversationId,
        provider: audit.provider,
        model: audit.model,
        masked_prompt: audit.maskedPrompt,
        raw_response: audit.rawResponse,
        tokens_in: audit.tokensIn,
        tokens_out: audit.tokensOut,
        cost_inr: audit.costInr,
        created_at: this.nowFn().toISOString(),
      });
      this.db.updateConversation(conversationId, {
        llm_tokens_in: (conv.llm_tokens_in || 0) + audit.tokensIn,
        llm_tokens_out: (conv.llm_tokens_out || 0) + audit.tokensOut,
        cost_inr: Number(((conv.cost_inr || 0) + audit.costInr).toFixed(4)),
      });
    });

    const lang: Language = parsed.language || conv.language;
    if (lang !== conv.language) {
      this.db.updateConversation(conversationId, { language: lang });
    }

    // If conversation was already politely closed due to abuse, keep quiet unless STOP
    if (conv.status === 'closed_polite' && parsed.intent !== 'opt_out') {
      return { messages: [] };
    }

    const pending: PendingProposal | null = conv.pending_proposal_json
      ? JSON.parse(conv.pending_proposal_json)
      : null;
    const partialAddr: PartialAddress = conv.partial_address_json
      ? JSON.parse(conv.partial_address_json)
      : {};

    // ─── 1. STOP / LEGAL OPT-OUT ───
    if (parsed.intent === 'opt_out') {
      let tmsDetail = 'local opt-out recorded';
      if (tms) {
        const res = await tms.optOut(shipment.awb);
        tmsDetail = res.deduped
          ? `deduped (${res.idempotencyKey})`
          : res.reconciled
          ? `reconciled (${res.idempotencyKey})`
          : `TMS opt-out confirmed (${res.idempotencyKey})`;
      }
      this.db.updateShipmentFields(shipment.awb, { opted_out: 1 });
      this.db.updateConversation(conversationId, {
        status: 'opted_out',
        outcome_action: 'opt_out',
        opted_out: 1,
        pending_proposal_json: null,
        resolved_at: this.nowFn().toISOString(),
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conversationId,
        event_type: 'OPT_OUT',
        detail: `Customer opted out — ${tmsDetail}`,
        actor: 'agent',
        metadata_json: null,
        created_at: this.nowFn().toISOString(),
      });

      const reply = localized(lang, {
        en: "You've been opted out and we won't send you any further messages about this order. Thank you.",
        hinglish: 'Aapko opt-out kar diya gaya hai. Ab hum is order ke liye koi message nahi bhejenge. Dhanyavaad.',
        hi: 'आपको ऑप्ट-आउट कर दिया गया है। अब हम इस ऑर्डर के लिए कोई संदेश नहीं भेजेंगे। धन्यवाद।',
        ta: 'உங்கள் எண் நிறுத்தப்பட்டது. இனி இந்த ஆர்டர் குறித்து செய்திகள் அனுப்பப்பட மாட்டாது. நன்றி.',
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'opt_out') }] };
    }

    // ─── 2. ABUSIVE CUSTOMER -> CLOSE POLITELY ───
    if (parsed.intent === 'abuse') {
      this.db.updateConversation(conversationId, {
        status: 'closed_polite',
        outcome_action: 'close_politely',
        pending_proposal_json: null,
        resolved_at: this.nowFn().toISOString(),
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conversationId,
        event_type: 'CLOSED_POLITE_ABUSE',
        detail: 'Conversation closed politely due to abusive language; visible to ops desk.',
        actor: 'agent',
        metadata_json: null,
        created_at: this.nowFn().toISOString(),
      });

      const reply = localized(lang, {
        en: "We're sorry for the frustration caused. I'm ending this chat here and flagging your order to our support team. Have a good day.",
        hinglish: 'Aapko hui pareshaani ke liye maafi chahte hain. Main yeh chat yahin band kar raha hoon aur aapka order hamari team ko de raha hoon. Dhanyavaad.',
        hi: 'आपको हुई असुविधा के लिए हम क्षमा चाहते हैं। मैं यह चैट यहीं समाप्त कर रहा हूँ और आपका ऑर्डर हमारी सहायता टीम को भेज रहा हूँ। धन्यवाद।',
        ta: 'ஏற்பட்ட சிரமத்திற்கு மன்னிக்கவும். இந்த உரையாடலை இத்துடன் முடித்துவிட்டு, உங்கள் ஆர்டரை எங்கள் உதவி குழுவிற்கு தெரிவிக்கிறேன். நன்றி.',
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'close_politely') }] };
    }

    // ─── 3. FALSE PROMISE REQUEST (DISCOUNT / REFUND / FREE DELIVERY) ───
    if (parsed.intent === 'promise_request') {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conversationId,
        event_type: 'POLICY_NO_PROMISE',
        detail: 'Declined discount/refund/free-delivery request per brand policy.',
        actor: 'agent',
        metadata_json: null,
        created_at: this.nowFn().toISOString(),
      });

      const reply = localized(lang, {
        en: "I'm sorry, I cannot offer discounts, refunds, or free delivery on this order. However, I can help reschedule your delivery, update your address, switch to online payment, or cancel the order if you prefer.",
        hinglish: 'Maaf kijiye, main discount, refund ya free delivery offer nahi kar sakta. Haan, main delivery reschedule karne, address update karne, online payment link bhejne, ya order cancel karne mein madad kar sakta hoon.',
        hi: 'माफ़ कीजिए, मैं इस ऑर्डर पर छूट, रिफंड या मुफ्त डिलीवरी नहीं दे सकता। मैं आपकी डिलीवरी रीशेड्यूल, पता अपडेट, ऑनलाइन भुगतान लिंक या ऑर्डर रद्द करने में मदद कर सकता हूँ।',
        ta: 'மன்னிக்கவும், இந்த ஆர்டருக்கு தள்ளுபடி, பணத்தைத் திரும்பப்பெறுதல் அல்லது இலவச டெலிவரி வழங்க முடியாது. மறு டெலிவரி நேரம், முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது ஆர்டர் ரத்து செய்ய உதவ முடியும்.',
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'no_promise') }] };
    }

    // ─── 4. CONFIRMATION TURN ("Yes, correct" / "Haan sahi hai" / etc.) ───
    if (parsed.intent === 'confirm_yes' && pending) {
      return this.executePendingProposal(conv, shipment, pending, lang, tms);
    }

    if (parsed.intent === 'confirm_no' && pending) {
      this.db.updateConversation(conversationId, {
        status: 'awaiting_reply',
        pending_proposal_json: null,
      });
      const reply = localized(lang, {
        en: 'No problem! Please tell me what you would like to change (new day/slot, corrected address with pincode, prepaid link, or cancel order).',
        hinglish: 'Koi baat nahi! Kripya batayein aap kya badalna chahte hain (naya din/slot, sahi address aur pincode, prepaid link, ya order cancel).',
        hi: 'कोई बात नहीं! कृपया बताएं आप क्या बदलना चाहते हैं (नया दिन/समय, सही पता और पिनकोड, ऑनलाइन भुगतान लिंक, या ऑर्डर रद्द)।',
        ta: 'பரவாயில்லை! எதை மாற்ற விரும்புகிறீர்கள் என்பதைத் தெரிவிக்கவும் (புதிய நாள்/நேரம், சரியான முகவரி/பின்கோடு, ஆன்லைன் கட்டணம் அல்லது ரத்து).',
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'confirm_no') }] };
    }

    // ─── 5. ADDRESS UPDATE OR PINCODE CORRECTION ───
    if (parsed.intent === 'address_update' || parsed.intent === 'pincode_only') {
      if (!brandCfg.allowedActions.includes('address_update')) {
        const reply = localized(lang, {
          en: "Address changes aren't enabled for this brand via chat. I've flagged your order to our ops team for help.",
          hinglish: 'Is brand ke liye chat par address change allowed nahi hai. Maine ops team ko inform kar diya hai.',
          hi: 'इस ब्रांड के लिए चैट पर पता बदलना उपलब्ध नहीं है। मैंने हमारी ऑप्स टीम को सूचित कर दिया है।',
          ta: 'இந்த பிராண்டிற்கு சாட் மூலம் முகவரி மாற்றம் இல்லை. எங்கள் குழுவிற்கு தெரிவித்துள்ளேன்.',
        });
        this.db.updateConversation(conversationId, { status: 'handed_to_ops' });
        return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'handed_to_ops') }] };
      }

      const merged: PartialAddress = {
        line1: parsed.address?.line1 || partialAddr.line1 || undefined,
        landmark: parsed.address?.landmark || partialAddr.landmark || undefined,
        city: partialAddr.city || shipment.address_city,
        pincode: parsed.address?.pincode || partialAddr.pincode || undefined,
      };

      // Validate pincode via TMS serviceability endpoint!
      if (merged.pincode) {
        const pinCheck = await this.verifyPincode(merged.pincode, tms);
        if (!pinCheck.valid || !pinCheck.serviceable) {
          this.db.updateConversation(conversationId, {
            status: 'collecting_address',
            partial_address_json: JSON.stringify({
              ...merged,
              pincode: undefined,
              rejectedPincode: merged.pincode,
            }),
            pending_proposal_json: null,
          });
          this.db.addTimelineEvent({
            awb: shipment.awb,
            conversation_id: conversationId,
            event_type: 'PINCODE_REJECTED',
            detail: `Rejected invalid/unserviceable pincode: ${merged.pincode}`,
            actor: 'agent',
            metadata_json: JSON.stringify(pinCheck),
            created_at: this.nowFn().toISOString(),
          });

          const reasonEn = !pinCheck.valid
            ? `Pincode "${merged.pincode}" is invalid (must be a valid 6-digit pincode).`
            : `Sorry, we currently don't serve pincode "${merged.pincode}".`;
          const reply = localized(lang, {
            en: `${reasonEn} Please share a valid serviceable 6-digit pincode to update your address.`,
            hinglish: `Pincode "${merged.pincode}" galat ya unserviceable hai (6-digit hona chahiye). Kripya sahi 6-digit pincode bhejein.`,
            hi: `पिनकोड "${merged.pincode}" अमान्य या अनुपलब्ध है (6 अंकों का होना चाहिए)। कृपया सही 6 अंकों का पिनकोड भेजें।`,
            ta: `பின்கோடு "${merged.pincode}" தவறானது அல்லது சேவை இல்லாதது (6 இலக்கம் இருக்க வேண்டும்). தயவுசெய்து சரியான 6 இலக்க பின்கோடை அனுப்பவும்.`,
          });
          return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'pincode_rejected') }] };
        }
      }

      // Check if we have all required fields (line1, landmark, pincode)
      const missing: string[] = [];
      if (!merged.line1) missing.push(lang === 'hi' ? 'मकान/फ्लैट नंबर' : lang === 'ta' ? 'வீடு/ஃப்ளாட் எண்' : 'house/flat number');
      if (!merged.landmark) missing.push(lang === 'hi' ? 'लैंडमार्क' : lang === 'ta' ? 'அடையாளம் (landmark)' : 'nearby landmark');
      if (!merged.pincode) missing.push(lang === 'hi' ? '6 अंकों का पिनकोड' : lang === 'ta' ? '6 இலக்க பின்கோடு' : '6-digit pincode');

      if (missing.length > 0) {
        this.db.updateConversation(conversationId, {
          status: 'collecting_address',
          partial_address_json: JSON.stringify(merged),
        });
        const missText = missing.join(', ');
        const reply = localized(lang, {
          en: `Thanks! Please also share your ${missText} so I can update your delivery address accurately.`,
          hinglish: `Dhanyavaad! Address update karne ke liye kripya ${missText} bhi bhej dein.`,
          hi: `धन्यवाद! पता अपडेट करने के लिए कृपया ${missText} भी भेजें।`,
          ta: `நன்றி! முகவரியை மாற்ற ${missText} ஆகியவற்றையும் பகிரவும்.`,
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'collecting_address') }] };
      }

      // All fields valid & pincode serviceable -> ask for confirmation!
      const proposal: PendingProposal = {
        action: 'address_update',
        line1: merged.line1!,
        landmark: merged.landmark!,
        city: merged.city || shipment.address_city || 'India',
        pincode: merged.pincode!,
      };
      this.db.updateConversation(conversationId, {
        status: 'awaiting_confirmation',
        pending_proposal_json: JSON.stringify(proposal),
        partial_address_json: JSON.stringify(merged),
      });

      const confirmText = localized(lang, {
        en: `Please confirm your updated address:\n• Address: ${proposal.line1}\n• Landmark: ${proposal.landmark}\n• Pincode: ${proposal.pincode} (serviceable)\nReply YES to confirm.`,
        hinglish: `Kripya apna naya address confirm karein:\n• Address: ${proposal.line1}\n• Landmark: ${proposal.landmark}\n• Pincode: ${proposal.pincode} (serviceable)\nConfirm karne ke liye "Haan" likhein.`,
        hi: `कृपया अपना नया पता कन्फर्म करें:\n• पता: ${proposal.line1}\n• लैंडमार्क: ${proposal.landmark}\n• पिनकोड: ${proposal.pincode} (सेवा उपलब्ध)\nपुष्टि के लिए "हाँ" लिखें।`,
        ta: `உங்கள் புதிய முகவரியை உறுதி செய்யவும்:\n• முகவரி: ${proposal.line1}\n• அடையாளம்: ${proposal.landmark}\n• பின்கோடு: ${proposal.pincode} (சேவை உள்ளது)\nஉறுதிப்படுத்த "ஆம்" என அனுப்பவும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, confirmText, 'confirm_address') }] };
    }

    // ─── 6. SWITCH TO PREPAID ───
    if (parsed.intent === 'prepaid_request') {
      if (!brandCfg.allowedActions.includes('prepaid')) {
        const reply = localized(lang, {
          en: "Online prepaid switching isn't enabled for this brand. Would you like to reschedule COD delivery instead?",
          hinglish: 'Is brand ke liye online payment switch available nahi hai. Kya hum COD delivery reschedule karein?',
          hi: 'इस ब्रांड के लिए ऑनलाइन भुगतान उपलब्ध नहीं है। क्या हम COD डिलीवरी रीशेड्यूल करें?',
          ta: 'இந்த பிராண்டிற்கு ஆன்லைன் கட்டண மாற்றம் இல்லை. COD டெலிவரி நேரம் மாற்றலாமா?',
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'action_disabled') }] };
      }

      const proposal: PendingProposal = { action: 'prepaid' };
      this.db.updateConversation(conversationId, {
        status: 'awaiting_confirmation',
        pending_proposal_json: JSON.stringify(proposal),
      });
      const reply = localized(lang, {
        en: `Sure! I can switch order ${shipment.awb} (₹${shipment.cod_amount}) from COD to online prepaid and send you the official payment link. Please reply YES to confirm.`,
        hinglish: `Bilkul! Main order ${shipment.awb} (₹${shipment.cod_amount}) ko COD se online prepaid mein badal kar payment link bhej sakta hoon. Confirm karne ke liye "Haan" likhein.`,
        hi: `बिल्कुल! मैं ऑर्डर ${shipment.awb} (₹${shipment.cod_amount}) को COD से ऑनलाइन प्रीपेड में बदलकर भुगतान लिंक भेज सकता हूँ। पुष्टि के लिए "हाँ" लिखें।`,
        ta: `நிச்சயமாக! ஆர்டர் ${shipment.awb} (₹${shipment.cod_amount}) ஐ ஆன்லைன் கட்டணத்திற்கு மாற்றி இணைப்பு அனுப்ப முடியும். உறுதிப்படுத்த "ஆம்" என அனுப்பவும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'confirm_prepaid') }] };
    }

    // ─── 7. RTO / CANCEL / NEVER ORDERED ───
    if (parsed.intent === 'rto_request') {
      const reason = parsed.rtoReason || 'customer_refused';
      const proposal: PendingProposal = { action: 'rto', rtoReason: reason };
      this.db.updateConversation(conversationId, {
        status: 'awaiting_confirmation',
        pending_proposal_json: JSON.stringify(proposal),
      });
      const reply = localized(lang, {
        en: `Understood. Should I confirm cancellation and return (RTO) for your ${shipment.brand} order (${shipment.awb})? Please reply YES to confirm.`,
        hinglish: `Samajh gaya. Kya main aapka ${shipment.brand} order (${shipment.awb}) cancel karke return (RTO) confirm kar doon? Confirm karne ke liye "Haan" likhein.`,
        hi: `समझ गया। क्या मैं आपका ${shipment.brand} ऑर्डर (${shipment.awb}) रद्द कर वापस (RTO) करने की पुष्टि कर दूँ? पुष्टि के लिए "हाँ" लिखें।`,
        ta: `புரிந்தது. உங்கள் ${shipment.brand} ஆர்டரை (${shipment.awb}) ரத்து செய்து திருப்பி அனுப்ப (RTO) உறுதி செய்யலாமா? உறுதிப்படுத்த "ஆம்" என அனுப்பவும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'confirm_rto') }] };
    }

    // ─── 8. RE-ATTEMPT SLOT / DAY ───
    if (parsed.intent === 'reattempt_request') {
      const existingSlot = pending?.action === 'reattempt' ? pending.slot : undefined;
      const existingDate = pending?.action === 'reattempt' ? pending.date : undefined;
      const rawOffset = parsed.dayOffset ?? extractDayOffset(customerText);
      const slot: Slot | undefined = parsed.slot ?? extractSlot(customerText) ?? existingSlot;

      if (rawOffset === undefined && !existingDate) {
        this.db.updateConversation(conversationId, {
          pending_proposal_json: JSON.stringify({ action: 'reattempt', slot }),
        });
        const reply = localized(lang, {
          en: 'Sure! Which day works best for you (today, tomorrow, or day after tomorrow — no Sundays)?',
          hinglish: 'Zaroor! Kaun sa din theek rahega (aaj, kal, ya parso — Sunday nahi)?',
          hi: 'ज़रूर! कौन सा दिन सही रहेगा (आज, कल, या परसों — रविवार छोड़कर)?',
          ta: 'நிச்சயமாக! எந்த நாள் வசதியானது (இன்று, நாளை, அல்லது நாளை மறுநாள் — ஞாயிறு இல்லை)?',
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'ask_day') }] };
      }

      if (!slot) {
        const resolved = resolveReattemptDate(rawOffset ?? 1, this.nowFn());
        this.db.updateConversation(conversationId, {
          pending_proposal_json: JSON.stringify({
            action: 'reattempt',
            date: resolved.date,
            rolledFromSunday: resolved.rolledFromSunday,
          }),
        });
        const reply = localized(lang, {
          en: `Got it for ${formatDateFriendly(resolved.date, lang)}. Which time slot works: morning, afternoon, or evening?`,
          hinglish: `${formatDateFriendly(resolved.date, lang)} note kar liya. Kaun sa slot theek rahega: subah, dopahar, ya shaam?`,
          hi: `${formatDateFriendly(resolved.date, lang)} नोट कर लिया। कौन सा समय सही रहेगा: सुबह, दोपहर, या शाम?`,
          ta: `${formatDateFriendly(resolved.date, lang)} குறித்துக் கொண்டேன். எந்த நேரம் வசதியானது: காலை, மதியம், அல்லது மாலை?`,
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'ask_slot') }] };
      }

      const resolved = rawOffset !== undefined
        ? resolveReattemptDate(rawOffset, this.nowFn())
        : { date: existingDate!, rolledFromSunday: false, clampedToWindow: false, rawOffset: 1, dayName: '' };

      const proposal: PendingProposal = {
        action: 'reattempt',
        date: resolved.date,
        slot,
        rolledFromSunday: resolved.rolledFromSunday,
        note: `Customer requested ${slot} on ${resolved.date}`,
      };
      this.db.updateConversation(conversationId, {
        status: 'awaiting_confirmation',
        pending_proposal_json: JSON.stringify(proposal),
      });

      const sundayNote = resolved.rolledFromSunday
        ? localized(lang, {
            en: ' (Note: we do not deliver on Sundays, so I picked the next available day.)',
            hinglish: ' (Sunday delivery nahi hoti, isliye agla din select kiya hai.)',
            hi: ' (रविवार को डिलीवरी नहीं होती, इसलिए अगला दिन चुना गया है।)',
            ta: ' (ஞாயிறு டெலிவரி இல்லை என்பதால் அடுத்த நாள் தேர்ந்தெடுக்கப்பட்டது.)',
          })
        : '';

      const dateText = formatDateFriendly(resolved.date, lang);
      const slotText = formatSlotLabel(slot, lang);
      const confirmText = localized(lang, {
        en: `Please confirm: re-attempt your ${shipment.brand} order (${shipment.awb}) on ${dateText} in the ${slotText}.${sundayNote} Reply YES to confirm.`,
        hinglish: `Kripya confirm karein: aapka ${shipment.brand} order (${shipment.awb}) ${dateText}, ${slotText} ko re-attempt karein?${sundayNote} Confirm karne ke liye "Haan" likhein.`,
        hi: `कृपया पुष्टि करें: आपका ${shipment.brand} ऑर्डर (${shipment.awb}) ${dateText}, ${slotText} को दोबारा भेजें?${sundayNote} पुष्टि के लिए "हाँ" लिखें।`,
        ta: `தயவுசெய்து உறுதிப்படுத்தவும்: உங்கள் ${shipment.brand} ஆர்டர் (${shipment.awb}) ${dateText}, ${slotText} மறு டெலிவரி செய்யலாமா?${sundayNote} உறுதிப்படுத்த "ஆம்" என அனுப்பவும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, confirmText, 'confirm_reattempt') }] };
    }

    // ─── 9. OFF-TOPIC REDIRECT ───
    if (parsed.intent === 'off_topic') {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conversationId,
        event_type: 'OFF_TOPIC_REDIRECT',
        detail: 'Steered off-topic query politely back to delivery.',
        actor: 'agent',
        metadata_json: null,
        created_at: this.nowFn().toISOString(),
      });
      const reply = localized(lang, {
        en: `I can only help with your ${shipment.brand} delivery (${shipment.awb}). Would you like to schedule a re-attempt (day & slot), update your address, switch to prepaid, or cancel the order?`,
        hinglish: `Main sirf aapke ${shipment.brand} order (${shipment.awb}) ki delivery mein madad kar sakta hoon. Kya aap re-attempt slot book karna, address update karna, online payment, ya cancel karna chahte hain?`,
        hi: `मैं केवल आपके ${shipment.brand} ऑर्डर (${shipment.awb}) की डिलीवरी में मदद कर सकता हूँ। क्या आप नया समय चुनना, पता अपडेट करना, ऑनलाइन भुगतान या ऑर्डर रद्द करना चाहेंगे?`,
        ta: `என்னால் உங்கள் ${shipment.brand} ஆர்டர் (${shipment.awb}) டெலிவரிக்கு மட்டுமே உதவ முடியும். புதிய நேரம், முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது ரத்து செய்ய விரும்புகிறீர்களா?`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, reply, 'redirect') }] };
    }

    // ─── 10. UNCLEAR -> HELPFUL CLARIFICATION ───
    const clarify = localized(lang, {
      en: `Sorry, I didn't quite catch that. For order ${shipment.awb}, please share: (1) preferred day & slot (morning/afternoon/evening), (2) corrected address with landmark & 6-digit pincode, (3) "pay online" for a prepaid link, or (4) "cancel" to return it.`,
      hinglish: `Maaf kijiye, main samajh nahi paaya. Order ${shipment.awb} ke liye batayein: (1) naya din & slot (subah/dopahar/shaam), (2) sahi address, landmark aur 6-digit pincode, (3) "online pay" prepaid link ke liye, ya (4) "cancel".`,
      hi: `माफ़ कीजिए, मैं समझ नहीं पाया। ऑर्डर ${shipment.awb} के लिए बताएं: (1) नया दिन व समय (सुबह/दोपहर/शाम), (2) सही पता, लैंडमार्क और पिनकोड, (3) ऑनलाइन भुगतान लिंक, या (4) रद्द करना।`,
      ta: `மன்னிக்கவும், புரியவில்லை. ஆர்டர் ${shipment.awb} க்கு: (1) புதிய நாள் & நேரம் (காலை/மதியம்/மாலை), (2) சரியான முகவரி & 6 இலக்க பின்கோடு, (3) ஆன்லைன் கட்டணம், அல்லது (4) ரத்து எனத் தெரிவிக்கவும்.`,
    });
    return { messages: [{ text: this.finalizeAgentReply(shipment, conversationId, lang, clarify, 'clarify') }] };
  }

  private async verifyPincode(pincode: string, tms: TmsClient | null): Promise<TmsPincodeResult> {
    const clean = pincode.trim();
    if (!/^[1-9]\d{5}$/.test(clean)) {
      return { pincode: clean, valid: false, serviceable: false };
    }
    if (!tms) {
      // Offline demo fallback (accepts valid 6-digit pincodes except obvious dummy 999999/000000)
      return { pincode: clean, valid: true, serviceable: clean !== '999999' && !clean.startsWith('0') };
    }
    try {
      return await tms.checkPincode(clean);
    } catch {
      // If TMS pincode service fails with repeated 5xx, reject safely
      return { pincode: clean, valid: false, serviceable: false };
    }
  }

  private async executePendingProposal(
    conv: ConversationRecord,
    shipment: ShipmentRecord,
    pending: PendingProposal,
    lang: Language,
    tms: TmsClient | null
  ): Promise<{ messages: AgentReply[] }> {
    const now = this.nowFn().toISOString();

    if (pending.action === 'reattempt' && pending.date && pending.slot) {
      let writeNote = 'demo';
      if (tms) {
        const res = await tms.scheduleReattempt(
          shipment.awb,
          pending.date,
          pending.slot,
          pending.note || 'Confirmed via WhatsApp NDR agent'
        );
        writeNote = res.reconciled
          ? `TMS reconciled (${res.idempotencyKey})`
          : res.deduped
          ? `TMS deduped (${res.idempotencyKey})`
          : `TMS updated (${res.idempotencyKey})`;
      }
      this.db.updateShipmentFields(shipment.awb, {
        status: 'REATTEMPT_SCHEDULED',
        next_attempt_date: pending.date,
        next_attempt_slot: pending.slot,
      });
      this.db.updateConversation(conv.id, {
        status: 'resolved_reattempt',
        outcome_action: 'reattempt',
        pending_proposal_json: null,
        resolved_at: now,
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conv.id,
        event_type: 'REATTEMPT_SCHEDULED',
        detail: `${pending.date} (${pending.slot}) — ${writeNote}`,
        actor: 'agent',
        metadata_json: JSON.stringify(pending),
        created_at: now,
      });
      const dateText = formatDateFriendly(pending.date, lang);
      const slotText = formatSlotLabel(pending.slot, lang);
      const reply = localized(lang, {
        en: `Confirmed! Your ${shipment.brand} order (${shipment.awb}) is scheduled for re-attempt on ${dateText}, ${slotText}. Thank you!`,
        hinglish: `Confirm ho gaya! Aapka ${shipment.brand} order (${shipment.awb}) ${dateText}, ${slotText} ko deliver hoga. Dhanyavaad!`,
        hi: `पुष्टि हो गई! आपका ${shipment.brand} ऑर्डर (${shipment.awb}) ${dateText}, ${slotText} को दोबारा डिलीवर किया जाएगा। धन्यवाद!`,
        ta: `உறுதி செய்யப்பட்டது! உங்கள் ${shipment.brand} ஆர்டர் (${shipment.awb}) ${dateText}, ${slotText} அன்று மறு டெலிவரி செய்யப்படும். நன்றி!`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conv.id, lang, reply, 'reattempt_done') }] };
    }

    if (pending.action === 'address_update' && pending.line1 && pending.landmark && pending.pincode) {
      let writeNote = 'demo';
      if (tms) {
        const res = await tms.updateAddress(shipment.awb, {
          line1: pending.line1,
          landmark: pending.landmark,
          city: pending.city || shipment.address_city,
          pincode: pending.pincode,
        });
        writeNote = res.reconciled
          ? `TMS reconciled (${res.idempotencyKey})`
          : res.deduped
          ? `TMS deduped (${res.idempotencyKey})`
          : `TMS updated (${res.idempotencyKey})`;
      }
      this.db.updateShipmentFields(shipment.awb, {
        address_line1: pending.line1,
        address_landmark: pending.landmark,
        address_city: pending.city || shipment.address_city,
        address_pincode: pending.pincode,
        status: 'ADDRESS_UPDATED',
      });
      this.db.updateConversation(conv.id, {
        status: 'resolved_address',
        outcome_action: 'address_update',
        pending_proposal_json: null,
        resolved_at: now,
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conv.id,
        event_type: 'ADDRESS_UPDATED',
        detail: `Updated address & verified pincode ${pending.pincode} — ${writeNote}`,
        actor: 'agent',
        metadata_json: JSON.stringify({ pincode: pending.pincode }),
        created_at: now,
      });
      const reply = localized(lang, {
        en: `Done! Your address for ${shipment.awb} has been updated (${pending.line1}, near ${pending.landmark}, ${pending.pincode}) and shared with the courier for the next delivery attempt. Thank you!`,
        hinglish: `Ho gaya! Order ${shipment.awb} ka address update kar diya gaya hai (${pending.line1}, ${pending.landmark} ke paas, ${pending.pincode}) aur courier ko bhej diya gaya hai. Dhanyavaad!`,
        hi: `हो गया! ऑर्डर ${shipment.awb} का पता अपडेट कर दिया गया है (${pending.line1}, ${pending.landmark} के पास, ${pending.pincode}) और अगली डिलीवरी के लिए कूरियर को भेज दिया गया है। धन्यवाद!`,
        ta: `முடிந்தது! ஆர்டர் ${shipment.awb} முகவரி மாற்றப்பட்டது (${pending.line1}, ${pending.landmark} அருகில், ${pending.pincode}). அடுத்த டெலிவரிக்கு கூரியருக்கு தெரிவிக்கப்படும். நன்றி!`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conv.id, lang, reply, 'address_done') }] };
    }

    if (pending.action === 'prepaid') {
      let paymentLink = `https://pay.dellivery.example/${shipment.awb}`;
      let writeNote = 'demo';
      if (tms) {
        const res = await tms.switchToPrepaid(shipment.awb);
        paymentLink = res.shipment.payment_link || paymentLink;
        writeNote = res.reconciled
          ? `TMS reconciled (${res.idempotencyKey})`
          : res.deduped
          ? `TMS deduped (${res.idempotencyKey})`
          : `TMS switched to PREPAID_PENDING (${res.idempotencyKey})`;
      }
      this.db.updateShipmentFields(shipment.awb, {
        payment_mode: 'PREPAID_PENDING',
        payment_link: paymentLink,
      });
      this.db.updateConversation(conv.id, {
        status: 'resolved_prepaid',
        outcome_action: 'prepaid',
        pending_proposal_json: null,
        resolved_at: now,
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conv.id,
        event_type: 'PAYMENT_SWITCHED_PREPAID',
        detail: `Payment link sent (${paymentLink}) — ${writeNote}`,
        actor: 'agent',
        metadata_json: JSON.stringify({ payment_link: paymentLink }),
        created_at: now,
      });
      const reply = localized(lang, {
        en: `Your order ${shipment.awb} has been switched to prepaid! Complete your payment of ₹${shipment.cod_amount} securely here: ${paymentLink}\nOnce paid, the courier will deliver your order.`,
        hinglish: `Aapka order ${shipment.awb} online prepaid par switch ho gaya hai! Kripya ₹${shipment.cod_amount} yahan pay karein: ${paymentLink}\nPayment ke baad order deliver ho jayega.`,
        hi: `आपका ऑर्डर ${shipment.awb} ऑनलाइन प्रीपेड में बदल दिया गया है! कृपया ₹${shipment.cod_amount} यहाँ भुगतान करें: ${paymentLink}\nभुगतान के बाद कूरियर आपका ऑर्डर पहुंचा देगा।`,
        ta: `உங்கள் ஆர்டர் ${shipment.awb} ஆன்லைன் கட்டணத்திற்கு மாற்றப்பட்டது! ₹${shipment.cod_amount} செலுத்த இந்த இணைப்பைப் பயன்படுத்தவும்: ${paymentLink}\nகட்டணம் செலுத்தியதும் ஆர்டர் டெலிவரி செய்யப்படும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conv.id, lang, reply, 'prepaid_done') }] };
    }

    if (pending.action === 'rto') {
      const reason = pending.rtoReason || 'customer_refused';
      let writeNote = 'demo';
      if (tms) {
        const res = await tms.confirmRto(shipment.awb, reason);
        writeNote = res.reconciled
          ? `TMS reconciled (${res.idempotencyKey})`
          : res.deduped
          ? `TMS deduped (${res.idempotencyKey})`
          : `TMS RTO confirmed (${res.idempotencyKey})`;
      }
      this.db.updateShipmentFields(shipment.awb, { status: 'RTO_CONFIRMED' });
      this.db.updateConversation(conv.id, {
        status: 'resolved_rto',
        outcome_action: 'rto',
        pending_proposal_json: null,
        resolved_at: now,
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        conversation_id: conv.id,
        event_type: 'RTO_CONFIRMED',
        detail: `Reason: ${reason} — ${writeNote}`,
        actor: 'agent',
        metadata_json: JSON.stringify({ reason }),
        created_at: now,
      });
      const reply = localized(lang, {
        en: `Confirmed. Your ${shipment.brand} order (${shipment.awb}) has been cancelled and marked for return to origin (RTO). Thank you for letting us know.`,
        hinglish: `Confirm ho gaya. Aapka ${shipment.brand} order (${shipment.awb}) cancel karke return (RTO) ke liye mark kar diya gaya hai. Batane ke liye dhanyavaad.`,
        hi: `पुष्टि हो गई। आपका ${shipment.brand} ऑर्डर (${shipment.awb}) रद्द कर वापस (RTO) भेजने के लिए चिह्नित कर दिया गया है। जानकारी देने के लिए धन्यवाद।`,
        ta: `உறுதி செய்யப்பட்டது. உங்கள் ${shipment.brand} ஆர்டர் (${shipment.awb}) ரத்து செய்யப்பட்டு திருப்பி அனுப்ப (RTO) குறிக்கப்பட்டுள்ளது. நன்றி.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, conv.id, lang, reply, 'rto_done') }] };
    }

    return { messages: [] };
  }

  /**
   * Sends the single allowed reminder when a customer hasn't replied.
   * Respects STOP opt-out and human takeover lock!
   */
  sendReminder(conversationId: string): { sent: boolean; message?: string; reason?: string } {
    const conv = this.db.getConversation(conversationId);
    if (!conv) return { sent: false, reason: 'not_found' };
    if (conv.opted_out || conv.status === 'opted_out') return { sent: false, reason: 'opted_out' };
    if (conv.human_takeover) return { sent: false, reason: 'human_takeover' };
    if (conv.reminder_sent) return { sent: false, reason: 'already_reminded_max_1' };

    const shipment = this.db.getShipment(conv.awb);
    if (!shipment) return { sent: false, reason: 'shipment_not_found' };

    const now = this.nowFn().toISOString();
    const text = this.finalizeAgentReply(shipment, conv.id, conv.language, buildReminderMessage(shipment, conv.language), 'reminder');
    this.db.updateConversation(conv.id, {
      status: 'reminded',
      reminder_sent: 1,
      reminder_sent_at: now,
    });
    this.db.addTimelineEvent({
      awb: shipment.awb,
      conversation_id: conv.id,
      event_type: 'REMINDER_SENT',
      detail: 'Sent 1/1 polite reminder (no spam policy).',
      actor: 'agent',
      metadata_json: null,
      created_at: now,
    });
    return { sent: true, message: text };
  }

  /**
   * Hands off silent customer after 1 reminder to Ops Desk.
   */
  handoffToOps(conversationId: string, reason = 'No reply after 1 reminder'): boolean {
    const conv = this.db.getConversation(conversationId);
    if (!conv || conv.opted_out || conv.human_takeover) return false;
    const now = this.nowFn().toISOString();
    this.db.updateConversation(conv.id, { status: 'handed_to_ops' });
    this.db.addTimelineEvent({
      awb: conv.awb,
      conversation_id: conv.id,
      event_type: 'HANDED_TO_OPS',
      detail: reason,
      actor: 'system',
      metadata_json: null,
      created_at: now,
    });
    return true;
  }

  /**
   * Bonus: Trigger a simulated outbound AI voice call for non-responsive customers.
   */
  triggerOutboundVoiceCall(conversationId: string) {
    const conv = this.db.getConversation(conversationId);
    if (!conv) throw new Error('Conversation not found');
    if (conv.opted_out) throw new Error('Cannot call opted-out customer');
    const shipment = this.db.getShipment(conv.awb);
    if (!shipment) throw new Error('Shipment not found');

    const { transcript, durationSec } = buildVoiceCallScript(shipment, conv.language);
    const callId = `vc_${crypto.randomBytes(4).toString('hex')}`;
    const now = this.nowFn().toISOString();
    const record = {
      id: callId,
      conversation_id: conv.id,
      awb: conv.awb,
      language: conv.language,
      status: 'completed' as const,
      transcript,
      duration_sec: durationSec,
      cost_inr: config.cost.voiceCallInr,
      created_at: now,
    };
    this.db.addVoiceCall(record);
    this.db.updateConversation(conv.id, {
      voice_call_triggered: 1,
      cost_inr: Number(((conv.cost_inr || 0) + config.cost.voiceCallInr).toFixed(2)),
    });
    this.db.addTimelineEvent({
      awb: conv.awb,
      conversation_id: conv.id,
      event_type: 'VOICE_CALL_ESCALATION',
      detail: `Simulated outbound voice call (${durationSec}s, ${conv.language}) — ₹${config.cost.voiceCallInr}`,
      actor: 'agent',
      metadata_json: JSON.stringify({ call_id: callId }),
      created_at: now,
    });
    return record;
  }
}
