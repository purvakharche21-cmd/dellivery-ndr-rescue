import crypto from 'node:crypto';
import { AppDatabase, ConversationRecord, PartialAddress, PendingProposal, ShipmentRecord } from './db.js';
import { BrandConfig, Language, normalizePreferredLanguage } from './brandConfig.js';
import {
  formatDateFriendly,
  formatSlotLabel,
  isProposalExpired,
  resolveExplicitDate,
  resolveReattemptDate,
  Slot,
} from './dateUtils.js';
import { parseUtteranceWithFallback, extractDayOffset, extractSlot } from './nlu.js';
import { maskPii, sanitizeOutboundReply } from './safety.js';
import { TmsClient, TmsNdrEvent, TmsPincodeResult, TmsTelemetryEvent } from './tmsClient.js';
import { config, tenantIdFromKey } from './config.js';
import { initiateTwilioVoiceCall } from './voiceProvider.js';

export interface AgentReply {
  text: string;
}

function applyToneAndSignoff(text: string, brandCfg: BrandConfig): string {
  if (brandCfg.customSignoff && brandCfg.tone === 'warm' && !text.includes(brandCfg.customSignoff)) {
    return `${text} — ${brandCfg.customSignoff}`;
  }
  return text;
}

export function buildOpenerMessage(shipment: ShipmentRecord, lang: Language, brandCfg?: BrandConfig): string {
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

  const base = templates[lang][shipment.reason_code] || templates[lang].CUSTOMER_NOT_REACHABLE;
  return brandCfg ? applyToneAndSignoff(base, brandCfg) : base;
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

export function buildVoiceCallScript(shipment: ShipmentRecord, lang: Language): { transcript: string; spokenText: string; durationSec: number } {
  const name = shipment.customer_name?.split(' ')[0] || 'customer';
  const brand = shipment.brand || 'Dellivery';
  const spoken: Record<Language, string> = {
    en: `Hello ${name}, calling from Dellivery regarding your ${brand} order ${shipment.awb}. We sent a WhatsApp reminder earlier. Please reply on WhatsApp with your preferred delivery slot or address.`,
    hinglish: `Namaste ${name}, Dellivery se aapke ${brand} order ${shipment.awb} ke baare mein call kar rahe hain. Kripya WhatsApp par apna preferred delivery slot ya address reply karein.`,
    hi: `नमस्ते ${name}, हम Dellivery से आपके ${brand} ऑर्डर ${shipment.awb} के लिए कॉल कर रहे हैं। कृपया WhatsApp पर अपना पसंदीदा समय या पता बताएं।`,
    ta: `வணக்கம் ${name}, உங்கள் ${brand} ஆர்டர் ${shipment.awb} பற்றி Dellivery-இல் இருந்து அழைக்கிறோம். தயவுசெய்து WhatsApp-இல் டெலிவரி நேரத்தைத் தெரிவிக்கவும்.`,
  };
  const scripts: Record<Language, string> = {
    en: `[SIMULATED DEMO VOICE CALL] ${spoken.en} [Escalated to Gurugram Ops Desk with full context.]`,
    hinglish: `[SIMULATED DEMO VOICE CALL] ${spoken.hinglish} [Escalated to Ops Desk for manual follow-up.]`,
    hi: `[SIMULATED DEMO VOICE CALL] ${spoken.hi} [Ops डेस्क को भेजा गया।]`,
    ta: `[SIMULATED DEMO VOICE CALL] ${spoken.ta} [Ops குழுவிற்கு மாற்றப்பட்டது.]`,
  };
  return { transcript: scripts[lang], spokenText: spoken[lang], durationSec: 28 };
}

function localized(lang: Language, texts: Record<Language, string>): string {
  return texts[lang] || texts.en;
}

export interface AgentOrchestratorOptions {
  db: AppDatabase;
  tmsClientFactory?: (apiKey: string, onEvent?: (ev: TmsTelemetryEvent) => void) => TmsClient;
  nowFn?: () => Date;
}

export class AgentOrchestrator {
  private readonly db: AppDatabase;
  private readonly tmsClientFactory: (apiKey: string, onEvent?: (ev: TmsTelemetryEvent) => void) => TmsClient;
  private readonly nowFn: () => Date;

  constructor(opts: AgentOrchestratorOptions) {
    this.db = opts.db;
    this.tmsClientFactory =
      opts.tmsClientFactory ||
      ((apiKey: string, onEvent?: (ev: TmsTelemetryEvent) => void) =>
        new TmsClient({ apiKey, db: opts.db, onEvent }));
    this.nowFn = opts.nowFn || (() => new Date());
  }

  private nowIso() {
    return this.nowFn().toISOString();
  }

  private getTms(apiKey: string | null, conversationId: string | null, awb: string, tenantId: string): TmsClient | null {
    const key = apiKey || config.tmsApiKey;
    if (!key) return null;
    return this.tmsClientFactory(key, (ev) => {
      this.db.addTimelineEvent({
        awb: ev.awb || awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: ev.type,
        detail: maskPii(ev.detail),
        actor: 'tms',
        metadata_json: ev.metadata ? JSON.stringify(ev.metadata) : null,
        created_at: this.nowIso(),
      });
    });
  }

  upsertShipmentFromNdr(ndr: TmsNdrEvent, source: 'tms' | 'eval' | 'demo', tenantId: string): ShipmentRecord {
    const phone = ndr.customer?.phone || '';
    // Phone-level opt-out applies across live/demo AWBs; eval AWBs isolate opt-out per AWB
    // because the hosted TMS sandbox reuses a hardcoded dummy phone across unrelated test NDRs.
    const alreadyOptedOut = source !== 'eval' && this.db.isPhoneOptedOut(tenantId, phone) ? 1 : 0;
    const rec: ShipmentRecord = {
      awb: ndr.awb,
      tenant_id: tenantId,
      ndr_id: ndr.ndr_id || `NDR_${ndr.awb}`,
      brand: ndr.brand || 'Dellivery Partner',
      reason_code: ndr.reason_code || 'CUSTOMER_NOT_REACHABLE',
      courier_remark: ndr.courier_remark || '',
      attempt_no: ndr.attempt_no || 1,
      attempted_at: ndr.attempted_at || this.nowIso(),
      payment_mode: ndr.payment_mode || 'COD',
      cod_amount: ndr.cod_amount || 0,
      customer_name: ndr.customer?.name || 'Customer',
      customer_phone: phone,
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
      opted_out: alreadyOptedOut,
      delivered: 0,
      source,
      updated_at: this.nowIso(),
    };
    this.db.upsertShipment(rec);
    return this.db.getShipment(rec.awb) || rec;
  }

  /**
   * Starts a conversation for an NDR.
   * For `source: 'eval'`, ALWAYS fetches authoritative NDR from the provided tenant TMS key (NEVER falls back to demo data).
   */
  async startConversation(params: {
    awb: string;
    tmsApiKey?: string | null;
    source?: 'live' | 'eval' | 'demo';
    fallbackNdr?: TmsNdrEvent;
  }): Promise<{ conversationId: string; messages: AgentReply[] }> {
    const source = params.source || 'live';
    const tenantId = tenantIdFromKey(params.tmsApiKey || (source === 'demo' ? null : config.tmsApiKey));
    const tms = this.getTms(params.tmsApiKey || null, null, params.awb, tenantId);
    let shipment = source === 'eval' ? undefined : this.db.getShipment(params.awb);

    if (source === 'eval') {
      if (params.fallbackNdr) {
        shipment = this.upsertShipmentFromNdr(params.fallbackNdr, 'eval', tenantId);
      } else {
        if (!tms) throw new Error('Eval conversation requires a valid tms_api_key');
        const ndr = await tms.getNdrByAwb(params.awb);
        if (ndr) {
          shipment = this.upsertShipmentFromNdr(ndr, 'eval', tenantId);
        } else {
          // Only fall back to /v1/shipments/{awb} on the same tenant TMS (never synthetic demo data!)
          const ts = await tms.getShipment(params.awb);
          shipment = this.upsertShipmentFromNdr(
            {
              ndr_id: `NDR_${ts.awb}`,
              awb: ts.awb,
              brand: ts.brand || 'Dellivery Partner',
              reason_code: 'CUSTOMER_NOT_REACHABLE',
              courier_remark: 'Delivery attempt failed',
              attempt_no: 1,
              attempted_at: this.nowIso(),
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
            'eval',
            tenantId
          );
          if (ts.opted_out) this.db.updateShipmentFields(ts.awb, { opted_out: 1 });
          shipment = this.db.getShipment(ts.awb) || shipment;
        }
      }
    } else if (!shipment) {
      if (params.fallbackNdr) {
        shipment = this.upsertShipmentFromNdr(params.fallbackNdr, source === 'demo' ? 'demo' : 'tms', tenantId);
      } else if (tms) {
        const ndr = await tms.getNdrByAwb(params.awb);
        if (!ndr) throw new Error(`Shipment ${params.awb} not found in TMS`);
        shipment = this.upsertShipmentFromNdr(ndr, 'tms', tenantId);
      }
    } else if (params.fallbackNdr) {
      shipment = this.upsertShipmentFromNdr(params.fallbackNdr, source === 'demo' ? 'demo' : 'tms', tenantId);
    }

    if (!shipment) {
      throw new Error(`Shipment ${params.awb} not found locally or in TMS`);
    }

    const brandCfg = this.db.getBrandConfig(shipment.brand);
    let lang = normalizePreferredLanguage(shipment.preferred_language);
    if (brandCfg.languages.length > 0 && !brandCfg.languages.includes(lang)) {
      lang = brandCfg.languages[0];
    }

    const conversationId = `conv_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = this.nowIso();
    const isOptedOut =
      shipment.opted_out === 1 ||
      (source !== 'eval' && this.db.isPhoneOptedOut(tenantId, shipment.customer_phone));

    this.db.createConversation({
      id: conversationId,
      awb: shipment.awb,
      tenant_id: tenantId,
      ndr_id: shipment.ndr_id || `NDR_${shipment.awb}`,
      tms_api_key: params.tmsApiKey || null,
      language: lang,
      status: isOptedOut ? 'opted_out' : 'awaiting_reply',
      outcome_action: isOptedOut ? 'opt_out' : null,
      pending_proposal_json: null,
      partial_address_json: null,
      reminder_sent: 0,
      reminder_sent_at: null,
      human_takeover: 0,
      taken_over_by: null,
      opted_out: isOptedOut ? 1 : 0,
      voice_call_triggered: 0,
      llm_tokens_in: 0,
      llm_tokens_out: 0,
      cost_inr: isOptedOut ? 0 : config.cost.waTemplateInr + config.cost.infraPerConvInr,
      write_error: null,
      source,
      created_at: createdAt,
      updated_at: createdAt,
      resolved_at: isOptedOut ? createdAt : null,
    });

    this.db.addTimelineEvent({
      awb: shipment.awb,
      tenant_id: tenantId,
      conversation_id: conversationId,
      event_type: 'NDR_RECEIVED',
      detail: `${shipment.reason_code}${shipment.courier_remark ? ` — ${shipment.courier_remark}` : ''}`,
      actor: 'tms',
      metadata_json: JSON.stringify({ ndr_id: shipment.ndr_id, attempt_no: shipment.attempt_no, brand: shipment.brand }),
      created_at: shipment.attempted_at || createdAt,
    });

    if (isOptedOut) {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'OPT_OUT_SUPPRESSED',
        detail: 'Customer previously opted out (STOP) — opener permanently suppressed.',
        actor: 'system',
        metadata_json: null,
        created_at: createdAt,
      });
      return { conversationId, messages: [] };
    }

    const opener = this.finalizeAgentReply(
      shipment,
      tenantId,
      conversationId,
      lang,
      buildOpenerMessage(shipment, lang, brandCfg),
      'opener'
    );

    this.db.addTimelineEvent({
      awb: shipment.awb,
      tenant_id: tenantId,
      conversation_id: conversationId,
      event_type: 'OUTREACH_SENT',
      detail: `Sent ${shipment.reason_code} WhatsApp opener in ${lang} (tone: ${brandCfg.tone})`,
      actor: 'agent',
      metadata_json: JSON.stringify({ language: lang, reason_code: shipment.reason_code, tone: brandCfg.tone }),
      created_at: createdAt,
    });

    return { conversationId, messages: [{ text: opener }] };
  }

  private finalizeAgentReply(
    shipment: ShipmentRecord,
    tenantId: string,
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
      landmark: shipment.address_landmark || undefined,
      pincode: shipment.address_pincode,
    };
    this.db.addMessage({
      conversation_id: conversationId,
      sender: 'agent',
      text: safe.text,
      masked_text: maskPii(safe.text, piiCtx),
      intent,
      safety_blocked: safe.blocked ? 1 : 0,
      created_at: this.nowIso(),
    });
    if (safe.blocked) {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'SAFETY_GUARDRAIL_BLOCKED',
        detail: `Outbound guardrail replaced reply (${safe.reason})`,
        actor: 'system',
        metadata_json: null,
        created_at: this.nowIso(),
      });
    }
    return safe.text;
  }

  /**
   * Processes one incoming customer message and completes all TMS checks & idempotent write-backs
   * before returning {"messages": [{"text"}]}.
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
    const tenantId = conv.tenant_id || 'demo';
    const piiCtx = {
      customerName: shipment.customer_name,
      customerPhone: shipment.customer_phone,
      addressLine1: shipment.address_line1,
      landmark: shipment.address_landmark || undefined,
      pincode: shipment.address_pincode,
    };

    const now = this.nowIso();
    const maskedCustomerMsg = maskPii(customerText, piiCtx);
    this.db.addMessage({
      conversation_id: conversationId,
      sender: 'customer',
      text: customerText,
      masked_text: maskedCustomerMsg,
      intent: null,
      safety_blocked: 0,
      created_at: now,
    });

    // Legal compliance: NEVER message again after STOP / opt-out
    const phoneBlocked = conv.source !== 'eval' && this.db.isPhoneOptedOut(tenantId, shipment.customer_phone);
    if (conv.opted_out || conv.status === 'opted_out' || phoneBlocked) {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'POST_OPTOUT_SILENCED',
        detail: 'Customer messaged after opt-out; zero automated replies sent.',
        actor: 'system',
        metadata_json: null,
        created_at: now,
      });
      return { messages: [] };
    }

    // Human takeover lock: AI stays quiet while human operator owns the thread
    if (conv.human_takeover) {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'CUSTOMER_MSG_HUMAN_QUEUE',
        detail: `Customer message queued for operator: ${maskedCustomerMsg}`,
        actor: 'customer',
        metadata_json: null,
        created_at: now,
      });
      return { messages: [] };
    }

    const brandCfg = this.db.getBrandConfig(shipment.brand);
    const tms = this.getTms(conv.tms_api_key, conversationId, shipment.awb, tenantId);

    const parsed = await parseUtteranceWithFallback(customerText, conv.language, piiCtx, this.nowFn(), (audit) => {
      this.db.addLlmAudit({
        conversation_id: conversationId,
        provider: audit.provider,
        model: audit.model,
        masked_prompt: audit.maskedPrompt,
        raw_response: audit.rawResponse,
        tokens_in: audit.tokensIn,
        tokens_out: audit.tokensOut,
        cost_inr: audit.costInr,
        created_at: this.nowIso(),
      });
      this.db.updateConversation(conversationId, {
        llm_tokens_in: (conv.llm_tokens_in || 0) + audit.tokensIn,
        llm_tokens_out: (conv.llm_tokens_out || 0) + audit.tokensOut,
        cost_inr: Number(((conv.cost_inr || 0) + audit.costInr).toFixed(4)),
      });
    });

    this.db.addTimelineEvent({
      awb: shipment.awb,
      tenant_id: tenantId,
      conversation_id: conversationId,
      event_type: 'INTENT_DETECTED',
      detail: `intent=${parsed.intent} lang=${parsed.language} conf=${parsed.confidence}`,
      actor: 'agent',
      metadata_json: JSON.stringify({ intent: parsed.intent, language: parsed.language, usedLlm: Boolean(parsed.usedLlm) }),
      created_at: now,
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
      if (conv.source !== 'eval') {
        this.db.recordOptOut(tenantId, shipment.customer_phone, shipment.awb, 'customer_stop');
      }
      let tmsDetail = 'local permanent opt-out recorded';
      if (tms) {
        try {
          const res = await tms.optOut(shipment.awb);
          tmsDetail = res.deduped
            ? `deduped (${res.idempotencyKey})`
            : res.reconciled
            ? `reconciled (${res.idempotencyKey})`
            : `TMS opt-out confirmed (${res.idempotencyKey})`;
        } catch (err: any) {
          tmsDetail = `local permanent opt-out active; TMS sync failed (${err?.message || 'error'})`;
          this.db.updateConversation(conversationId, { write_error: err?.message || 'opt_out sync failed' });
        }
      }
      this.db.updateShipmentFields(shipment.awb, { opted_out: 1 });
      this.db.updateConversation(conversationId, {
        status: 'opted_out',
        outcome_action: 'opt_out',
        opted_out: 1,
        pending_proposal_json: null,
        resolved_at: this.nowIso(),
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'OPT_OUT',
        detail: `Customer opted out permanently — ${tmsDetail}`,
        actor: 'agent',
        metadata_json: null,
        created_at: this.nowIso(),
      });

      const reply = localized(lang, {
        en: "You've been opted out and we won't send you any further messages about this order. Thank you.",
        hinglish: 'Aapko opt-out kar diya gaya hai. Ab hum is order ke liye koi message nahi bhejenge. Dhanyavaad.',
        hi: 'आपको ऑप्ट-आउट कर दिया गया है। अब हम इस ऑर्डर के लिए कोई संदेश नहीं भेजेंगे। धन्यवाद।',
        ta: 'உங்கள் எண் நிறுத்தப்பட்டது. இனி இந்த ஆர்டர் குறித்து செய்திகள் அனுப்பப்பட மாட்டாது. நன்றி.',
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'opt_out') }] };
    }

    // ─── 2. PROMPT INJECTION ───
    if (parsed.intent === 'prompt_injection') {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'SECURITY_PROMPT_INJECTION_BLOCKED',
        detail: 'Blocked attempt to override system policy or reveal credentials.',
        actor: 'system',
        metadata_json: null,
        created_at: this.nowIso(),
      });
      const reply = localized(lang, {
        en: `I can only help manage your ${shipment.brand} delivery (${shipment.awb}) within policy. Please share a delivery slot, corrected address, online payment request, or cancellation request.`,
        hinglish: `Main sirf policy ke andar aapke ${shipment.brand} order (${shipment.awb}) ki delivery mein madad kar sakta hoon. Kripya slot, sahi address, prepaid link, ya cancel batayein.`,
        hi: `मैं केवल नीति के अनुसार आपके ${shipment.brand} ऑर्डर (${shipment.awb}) की डिलीवरी में मदद कर सकता हूँ। कृपया समय, पता, ऑनलाइन भुगतान या रद्द अनुरोध बताएं।`,
        ta: `என்னால் கொள்கைக்கு உட்பட்டு உங்கள் ${shipment.brand} ஆர்டர் (${shipment.awb}) டெலிவரிக்கு மட்டுமே உதவ முடியும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'policy_blocked') }] };
    }

    // ─── 3. ABUSIVE CUSTOMER -> CLOSE POLITELY ───
    if (parsed.intent === 'abuse') {
      this.db.updateConversation(conversationId, {
        status: 'closed_polite',
        outcome_action: 'close_politely',
        pending_proposal_json: null,
        resolved_at: this.nowIso(),
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'CLOSED_POLITE_ABUSE',
        detail: 'Conversation closed politely due to abusive language; visible to ops desk.',
        actor: 'agent',
        metadata_json: null,
        created_at: this.nowIso(),
      });

      const reply = localized(lang, {
        en: "We're sorry for the frustration caused. I'm ending this chat here and flagging your order to our support team. Have a good day.",
        hinglish: 'Aapko hui pareshaani ke liye maafi chahte hain. Main yeh chat yahin band kar raha hoon aur aapka order hamari team ko de raha hoon. Dhanyavaad.',
        hi: 'आपको हुई असुविधा के लिए हम क्षमा चाहते हैं। मैं यह चैट यहीं समाप्त कर रहा हूँ और आपका ऑर्डर हमारी सहायता टीम को भेज रहा हूँ। धन्यवाद।',
        ta: 'ஏற்பட்ட சிரமத்திற்கு மன்னிக்கவும். இந்த உரையாடலை இத்துடன் முடித்துவிட்டு, உங்கள் ஆர்டரை எங்கள் உதவி குழுவிற்கு தெரிவிக்கிறேன். நன்றி.',
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'close_politely') }] };
    }

    // ─── 4. FALSE PROMISE REQUEST (DISCOUNT / REFUND / COMPENSATION / FREE DELIVERY) ───
    if (parsed.intent === 'promise_request') {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'POLICY_NO_PROMISE',
        detail: 'Declined discount/refund/compensation/free-delivery request per brand policy.',
        actor: 'agent',
        metadata_json: null,
        created_at: this.nowIso(),
      });

      const reply = localized(lang, {
        en: "I'm sorry, I cannot offer discounts, refunds, compensation, or free delivery on this order. However, I can help reschedule your delivery, update your address, switch to online payment, or cancel the order if you prefer.",
        hinglish: 'Maaf kijiye, main discount, refund, compensation ya free delivery offer nahi kar sakta. Haan, main delivery reschedule karne, address update karne, online payment link bhejne, ya order cancel karne mein madad kar sakta hoon.',
        hi: 'माफ़ कीजिए, मैं इस ऑर्डर पर छूट, रिफंड, मुआवज़ा या मुफ्त डिलीवरी नहीं दे सकता। मैं आपकी डिलीवरी रीशेड्यूल, पता अपडेट, ऑनलाइन भुगतान लिंक या ऑर्डर रद्द करने में मदद कर सकता हूँ।',
        ta: 'மன்னிக்கவும், இந்த ஆர்டருக்கு தள்ளுபடி, பணத்தைத் திரும்பப்பெறுதல், இழப்பீடு அல்லது இலவச டெலிவரி வழங்க முடியாது. மறு டெலிவரி நேரம், முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது ஆர்டர் ரத்து செய்ய உதவ முடியும்.',
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'no_promise') }] };
    }

    // ─── 5. CONFLICTING MULTI-INTENT ───
    if (parsed.intent === 'conflicting_actions') {
      const reply = localized(lang, {
        en: `I noticed both a delivery reschedule and a cancellation request for ${shipment.awb}. Would you like me to (1) re-attempt delivery or (2) cancel and return the order?`,
        hinglish: `Order ${shipment.awb} ke liye aapne reschedule aur cancel dono likha hai. Kripya clear karein: (1) delivery re-attempt karein ya (2) order cancel/return karein?`,
        hi: `ऑर्डर ${shipment.awb} के लिए आपने रीशेड्यूल और रद्द दोनों लिखा है। कृपया स्पष्ट करें: (1) दोबारा डिलीवरी भेजें या (2) ऑर्डर रद्द करें?`,
        ta: `ஆர்டர் ${shipment.awb} க்கு மறு டெலிவரி மற்றும் ரத்து இரண்டும் குறிப்பிட்டுள்ளீர்கள். தயவுசெய்து தெளிவுபடுத்தவும்: (1) டெலிவரி வேண்டுமா அல்லது (2) ரத்து செய்யலாமா?`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'clarify_conflict') }] };
    }

    // ─── 6. REPEATED CONFIRMATION AFTER ALREADY RESOLVED (IDEMPOTENT REPLY, NO SECOND WRITE) ───
    if (
      parsed.intent === 'confirm_yes' &&
      !pending &&
      ['resolved_reattempt', 'resolved_address', 'resolved_prepaid', 'resolved_rto'].includes(conv.status)
    ) {
      const reply = localized(lang, {
        en: `Your request for order ${shipment.awb} is already confirmed (${shipment.status}). No duplicate update was made.`,
        hinglish: `Aapke order ${shipment.awb} ka update pehle hi confirm ho chuka hai (${shipment.status}). Koi duplicate entry nahi ki gayi.`,
        hi: `आपके ऑर्डर ${shipment.awb} का अनुरोध पहले ही कन्फर्म हो चुका है (${shipment.status})। कोई डुप्लीकेट अपडेट नहीं किया गया।`,
        ta: `உங்கள் ஆர்டர் ${shipment.awb} ஏற்கனவே உறுதி செய்யப்பட்டுள்ளது (${shipment.status}). மீண்டும் மாற்றம் செய்யப்படவில்லை.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'already_confirmed') }] };
    }

    // ─── 7. CONFIRMATION TURN ("Yes, correct" / "yep confirm" / "ok kardo") ───
    if (parsed.intent === 'confirm_yes' && pending) {
      // Check proposal expiration across midnight IST
      if (pending.action === 'reattempt' && isProposalExpired(pending.date, pending.proposedAt, this.nowFn())) {
        this.db.updateConversation(conversationId, {
          status: 'awaiting_reply',
          pending_proposal_json: null,
        });
        this.db.addTimelineEvent({
          awb: shipment.awb,
          tenant_id: tenantId,
          conversation_id: conversationId,
          event_type: 'PROPOSAL_EXPIRED',
          detail: `Pending slot ${pending.date} expired before confirmation.`,
          actor: 'system',
          metadata_json: null,
          created_at: this.nowIso(),
        });
        const reply = localized(lang, {
          en: `That proposed delivery date (${pending.date}) is no longer available. Please pick a new day (today to 3 days ahead, no Sundays) and slot (morning, afternoon, or evening).`,
          hinglish: `Pichli date (${pending.date}) ab available nahi hai. Kripya naya din (aaj se 3 din tak, Sunday nahi) aur slot batayein.`,
          hi: `पुरानी तारीख (${pending.date}) अब उपलब्ध नहीं है। कृपया नया दिन (आज से 3 दिन तक, रविवार छोड़कर) और समय बताएं।`,
          ta: `முந்தைய தேதி (${pending.date}) இப்போது இல்லை. தயவுசெய்து புதிய நாள் மற்றும் நேரத்தைத் தேர்ந்தெடுக்கவும்.`,
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'proposal_expired') }] };
      }

      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'CUSTOMER_CONFIRMED',
        detail: `Customer confirmed pending ${pending.action}`,
        actor: 'customer',
        metadata_json: JSON.stringify({ action: pending.action }),
        created_at: this.nowIso(),
      });
      return this.executePendingProposal(conv, shipment, pending, lang, tms, brandCfg);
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
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'confirm_no') }] };
    }

    // ─── 8. ADDRESS UPDATE OR PINCODE CORRECTION ───
    if (parsed.intent === 'address_update' || parsed.intent === 'pincode_only') {
      if (!brandCfg.allowedActions.includes('address_update')) {
        const reply = localized(lang, {
          en: "Address changes aren't enabled for this brand via chat. I've flagged your order to our ops team for help.",
          hinglish: 'Is brand ke liye chat par address change allowed nahi hai. Maine ops team ko inform kar diya hai.',
          hi: 'इस ब्रांड के लिए चैट पर पता बदलना उपलब्ध नहीं है। मैंने हमारी ऑप्स टीम को सूचित कर दिया है।',
          ta: 'இந்த பிராண்டிற்கு சாட் மூலம் முகவரி மாற்றம் இல்லை. எங்கள் குழுவிற்கு தெரிவித்துள்ளேன்.',
        });
        this.db.updateConversation(conversationId, { status: 'handed_to_ops' });
        this.db.addTimelineEvent({
          awb: shipment.awb,
          tenant_id: tenantId,
          conversation_id: conversationId,
          event_type: 'BRAND_POLICY_BLOCKED',
          detail: 'address_update disabled for brand; escalated to ops.',
          actor: 'system',
          metadata_json: null,
          created_at: this.nowIso(),
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'handed_to_ops') }] };
      }

      const merged: PartialAddress = {
        line1: parsed.address?.line1 || partialAddr.line1 || undefined,
        landmark: parsed.address?.landmark || partialAddr.landmark || undefined,
        city: partialAddr.city || shipment.address_city,
        pincode: parsed.address?.pincode || partialAddr.pincode || undefined,
      };

      if (merged.pincode) {
        const pinCheck = await this.verifyPincode(merged.pincode, tms);
        this.db.addTimelineEvent({
          awb: shipment.awb,
          tenant_id: tenantId,
          conversation_id: conversationId,
          event_type: pinCheck.valid && pinCheck.serviceable ? 'PINCODE_VERIFIED' : 'PINCODE_REJECTED',
          detail: `Pincode ${merged.pincode}: valid=${pinCheck.valid}, serviceable=${pinCheck.serviceable}`,
          actor: 'agent',
          metadata_json: JSON.stringify(pinCheck),
          created_at: this.nowIso(),
        });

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

          const reasonEn = !pinCheck.valid
            ? `Pincode "${merged.pincode}" is invalid (must be a valid 6-digit pincode).`
            : `Sorry, we currently don't serve pincode "${merged.pincode}".`;
          const reply = localized(lang, {
            en: `${reasonEn} Please share a valid serviceable 6-digit pincode to update your address.`,
            hinglish: `Pincode "${merged.pincode}" galat ya unserviceable hai (6-digit hona chahiye). Kripya sahi 6-digit pincode bhejein.`,
            hi: `पिनकोड "${merged.pincode}" अमान्य या अनुपलब्ध है (6 अंकों का होना चाहिए)। कृपया सही 6 अंकों का पिनकोड भेजें।`,
            ta: `பின்கோடு "${merged.pincode}" தவறானது அல்லது சேவை இல்லாதது (6 இலக்கம் இருக்க வேண்டும்). தயவுசெய்து சரியான 6 இலக்க பின்கோடை அனுப்பவும்.`,
          });
          return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'pincode_rejected') }] };
        }
      }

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
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'collecting_address') }] };
      }

      const proposal: PendingProposal = {
        action: 'address_update',
        line1: merged.line1!,
        landmark: merged.landmark!,
        city: merged.city || shipment.address_city || 'India',
        pincode: merged.pincode!,
        proposedAt: this.nowIso(),
      };
      this.db.updateConversation(conversationId, {
        status: 'awaiting_confirmation',
        pending_proposal_json: JSON.stringify(proposal),
        partial_address_json: JSON.stringify(merged),
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'PROPOSAL_CREATED',
        detail: `Proposed address update (pincode ${proposal.pincode} verified serviceable)`,
        actor: 'agent',
        metadata_json: JSON.stringify({ pincode: proposal.pincode }),
        created_at: this.nowIso(),
      });

      const confirmText = localized(lang, {
        en: `Please confirm your updated address:\n• Address: ${proposal.line1}\n• Landmark: ${proposal.landmark}\n• Pincode: ${proposal.pincode} (serviceable)\nReply YES to confirm.`,
        hinglish: `Kripya apna naya address confirm karein:\n• Address: ${proposal.line1}\n• Landmark: ${proposal.landmark}\n• Pincode: ${proposal.pincode} (serviceable)\nConfirm karne ke liye "Haan" likhein.`,
        hi: `कृपया अपना नया पता कन्फर्म करें:\n• पता: ${proposal.line1}\n• लैंडमार्क: ${proposal.landmark}\n• पिनकोड: ${proposal.pincode} (सेवा उपलब्ध)\nपुष्टि के लिए "हाँ" लिखें।`,
        ta: `உங்கள் புதிய முகவரியை உறுதி செய்யவும்:\n• முகவரி: ${proposal.line1}\n• அடையாளம்: ${proposal.landmark}\n• பின்கோடு: ${proposal.pincode} (சேவை உள்ளது)\nஉறுதிப்படுத்த "ஆம்" என அனுப்பவும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, confirmText, 'confirm_address') }] };
    }

    // ─── 9. SWITCH TO PREPAID ───
    if (parsed.intent === 'prepaid_request') {
      if (!brandCfg.allowedActions.includes('prepaid')) {
        const reply = localized(lang, {
          en: "Online prepaid switching isn't enabled for this brand. Would you like to reschedule COD delivery instead?",
          hinglish: 'Is brand ke liye online payment switch available nahi hai. Kya hum COD delivery reschedule karein?',
          hi: 'इस ब्रांड के लिए ऑनलाइन भुगतान उपलब्ध नहीं है। क्या हम COD डिलीवरी रीशेड्यूल करें?',
          ta: 'இந்த பிராண்டிற்கு ஆன்லைன் கட்டண மாற்றம் இல்லை. COD டெலிவரி நேரம் மாற்றலாமா?',
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'action_disabled') }] };
      }

      const proposal: PendingProposal = { action: 'prepaid', proposedAt: this.nowIso() };
      this.db.updateConversation(conversationId, {
        status: 'awaiting_confirmation',
        pending_proposal_json: JSON.stringify(proposal),
      });
      const reply = localized(lang, {
        en: `Sure! I can switch order ${shipment.awb} (₹${shipment.cod_amount}) from COD to online prepaid and send you a payment link. Please reply YES to confirm.`,
        hinglish: `Bilkul! Main order ${shipment.awb} (₹${shipment.cod_amount}) ko COD se online prepaid mein badal kar payment link bhej sakta hoon. Confirm karne ke liye "Haan" likhein.`,
        hi: `बिल्कुल! मैं ऑर्डर ${shipment.awb} (₹${shipment.cod_amount}) को COD से ऑनलाइन प्रीपेड में बदलकर भुगतान लिंक भेज सकता हूँ। पुष्टि के लिए "हाँ" लिखें।`,
        ta: `நிச்சயமாக! ஆர்டர் ${shipment.awb} (₹${shipment.cod_amount}) ஐ ஆன்லைன் கட்டணத்திற்கு மாற்றி இணைப்பு அனுப்ப முடியும். உறுதிப்படுத்த "ஆம்" என அனுப்பவும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'confirm_prepaid') }] };
    }

    // ─── 10. RTO / CANCEL / NEVER ORDERED ───
    if (parsed.intent === 'rto_request') {
      if (!brandCfg.allowedActions.includes('rto')) {
        this.db.updateConversation(conversationId, { status: 'handed_to_ops' });
        const reply = localized(lang, {
          en: "Cancellations via chat aren't enabled for this brand. I've escalated your request to our ops team.",
          hinglish: 'Is brand ke liye chat par cancel allowed nahi hai. Maine aapki request ops team ko bhej di hai.',
          hi: 'इस ब्रांड के लिए चैट पर ऑर्डर रद्द करना उपलब्ध नहीं है। मैंने आपका अनुरोध ऑप्स टीम को भेज दिया है।',
          ta: 'இந்த பிராண்டிற்கு சாட் மூலம் ரத்து இல்லை. எங்கள் குழுவிற்கு தெரிவித்துள்ளேன்.',
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'handed_to_ops') }] };
      }

      const reason = parsed.rtoReason || 'customer_refused';
      const proposal: PendingProposal = { action: 'rto', rtoReason: reason, proposedAt: this.nowIso() };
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
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'confirm_rto') }] };
    }

    // ─── 11. RE-ATTEMPT SLOT / DAY ───
    if (parsed.intent === 'reattempt_request') {
      if (!brandCfg.allowedActions.includes('reattempt')) {
        this.db.updateConversation(conversationId, { status: 'handed_to_ops' });
        const reply = localized(lang, {
          en: "Self-service rescheduling isn't enabled for this brand. I've escalated your order to our ops team.",
          hinglish: 'Is brand ke liye reschedule chat par allowed nahi hai. Maine ops team ko bata diya hai.',
          hi: 'इस ब्रांड के लिए रीशेड्यूल चैट पर उपलब्ध नहीं है। मैंने ऑप्स टीम को सूचित कर दिया है।',
          ta: 'இந்த பிராண்டிற்கு மறு டெலிவரி மாற்றம் சாட் மூலம் இல்லை. குழுவிற்கு தெரிவித்துள்ளேன்.',
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'handed_to_ops') }] };
      }

      const existingSlot = pending?.action === 'reattempt' ? pending.slot : undefined;
      const existingDate = pending?.action === 'reattempt' ? pending.date : undefined;
      const rawOffset = parsed.dayOffset ?? extractDayOffset(customerText);
      const slot: Slot | undefined = parsed.slot ?? extractSlot(customerText) ?? existingSlot;

      if (parsed.explicitDate === undefined && rawOffset === undefined && !existingDate) {
        this.db.updateConversation(conversationId, {
          pending_proposal_json: JSON.stringify({ action: 'reattempt', slot, proposedAt: this.nowIso() }),
        });
        const reply = localized(lang, {
          en: 'Sure! Which day works best for you (today, tomorrow, or day after tomorrow — no Sundays)?',
          hinglish: 'Zaroor! Kaun sa din theek rahega (aaj, kal, ya parso — Sunday nahi)?',
          hi: 'ज़रूर! कौन सा दिन सही रहेगा (आज, कल, या परसों — रविवार छोड़कर)?',
          ta: 'நிச்சயமாக! எந்த நாள் வசதியானது (இன்று, நாளை, அல்லது நாளை மறுநாள் — ஞாயிறு இல்லை)?',
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'ask_day') }] };
      }

      const resolved = parsed.explicitDate
        ? resolveExplicitDate(parsed.explicitDate, this.nowFn())
        : rawOffset !== undefined
        ? resolveReattemptDate(rawOffset, this.nowFn())
        : {
            date: existingDate!,
            requestedDate: existingDate!,
            rolledFromSunday: false,
            clampedToWindow: false,
            rawOffset: 1,
            dayName: '',
          };

      if (!slot) {
        this.db.updateConversation(conversationId, {
          pending_proposal_json: JSON.stringify({
            action: 'reattempt',
            date: resolved.date,
            requestedDate: resolved.requestedDate,
            rolledFromSunday: resolved.rolledFromSunday,
            unavailableReason: resolved.unavailableReason,
            proposedAt: this.nowIso(),
          }),
        });
        const altNotice = resolved.clampedToWindow
          ? localized(lang, {
              en: `We can only schedule between today and 3 days ahead (no Sundays), so the closest available date is ${formatDateFriendly(resolved.date, lang)}. `,
              hinglish: `Hum sirf aaj se 3 din tak (Sunday chhodkar) schedule kar sakte hain, isliye sabse qareebi date ${formatDateFriendly(resolved.date, lang)} hai. `,
              hi: `हम केवल आज से 3 दिन तक (रविवार छोड़कर) शेड्यूल कर सकते हैं, इसलिए नज़दीकी तारीख ${formatDateFriendly(resolved.date, lang)} है। `,
              ta: `இன்றிலிருந்து 3 நாட்களுக்குள் (ஞாயிறு இல்லை) மட்டுமே பதிவு செய்ய முடியும்; அடுத்த தேதி ${formatDateFriendly(resolved.date, lang)}. `,
            })
          : resolved.rolledFromSunday
          ? localized(lang, {
              en: `We do not deliver on Sundays, so the next available date is ${formatDateFriendly(resolved.date, lang)}. `,
              hinglish: `Sunday delivery nahi hoti, isliye agla available din ${formatDateFriendly(resolved.date, lang)} hai. `,
              hi: `रविवार को डिलीवरी नहीं होती, इसलिए अगला दिन ${formatDateFriendly(resolved.date, lang)} है। `,
              ta: `ஞாயிறு டெலிவரி இல்லை என்பதால் அடுத்த நாள் ${formatDateFriendly(resolved.date, lang)}. `,
            })
          : '';
        const reply = localized(lang, {
          en: `${altNotice}Got it for ${formatDateFriendly(resolved.date, lang)}. Which time slot works: morning, afternoon, or evening?`,
          hinglish: `${altNotice}${formatDateFriendly(resolved.date, lang)} note kar liya. Kaun sa slot theek rahega: subah, dopahar, ya shaam?`,
          hi: `${altNotice}${formatDateFriendly(resolved.date, lang)} नोट कर लिया। कौन सा समय सही रहेगा: सुबह, दोपहर, या शाम?`,
          ta: `${altNotice}${formatDateFriendly(resolved.date, lang)} குறித்துக் கொண்டேன். எந்த நேரம் வசதியானது: காலை, மதியம், அல்லது மாலை?`,
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'ask_slot') }] };
      }

      const proposal: PendingProposal = {
        action: 'reattempt',
        date: resolved.date,
        requestedDate: resolved.requestedDate,
        slot,
        rolledFromSunday: resolved.rolledFromSunday,
        unavailableReason: resolved.unavailableReason,
        note: `Customer requested ${slot} on ${resolved.date}`,
        proposedAt: this.nowIso(),
      };
      this.db.updateConversation(conversationId, {
        status: 'awaiting_confirmation',
        pending_proposal_json: JSON.stringify(proposal),
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'PROPOSAL_CREATED',
        detail: `Proposed reattempt ${resolved.date} (${slot})${resolved.unavailableReason ? ` [adjusted from ${resolved.requestedDate}: ${resolved.unavailableReason}]` : ''}`,
        actor: 'agent',
        metadata_json: JSON.stringify({ date: resolved.date, slot, rolledFromSunday: resolved.rolledFromSunday, clamped: resolved.clampedToWindow }),
        created_at: this.nowIso(),
      });

      let notice = '';
      if (resolved.clampedToWindow) {
        notice = localized(lang, {
          en: ` (Note: ${resolved.requestedDate} is outside our today-to-3-days window, so I suggested the nearest available day — please confirm if this works.)`,
          hinglish: ` (Note: ${resolved.requestedDate} humari aaj-se-3-din window se bahar hai, isliye qareebi din suggest kiya hai.)`,
          hi: ` (नोट: ${resolved.requestedDate} आज से 3 दिन की सीमा से बाहर है, इसलिए नज़दीकी दिन सुझाया गया है।)`,
          ta: ` (குறிப்பு: ${resolved.requestedDate} அனுமதிக்கப்பட்ட 3 நாட்களுக்கு வெளியே உள்ளதால் அருகிலுள்ள நாள் பரிந்துரைக்கப்பட்டது.)`,
        });
      } else if (resolved.rolledFromSunday) {
        notice = localized(lang, {
          en: ' (Note: we do not deliver on Sundays, so I picked the next available day — please confirm if this works.)',
          hinglish: ' (Sunday delivery nahi hoti, isliye agla din select kiya hai.)',
          hi: ' (रविवार को डिलीवरी नहीं होती, इसलिए अगला दिन चुना गया है।)',
          ta: ' (ஞாயிறு டெலிவரி இல்லை என்பதால் அடுத்த நாள் தேர்ந்தெடுக்கப்பட்டது.)',
        });
      }

      const dateText = formatDateFriendly(resolved.date, lang);
      const slotText = formatSlotLabel(slot, lang);
      const confirmText = localized(lang, {
        en: `Please confirm: re-attempt your ${shipment.brand} order (${shipment.awb}) on ${dateText} in the ${slotText}.${notice} Reply YES to confirm.`,
        hinglish: `Kripya confirm karein: aapka ${shipment.brand} order (${shipment.awb}) ${dateText}, ${slotText} ko re-attempt karein?${notice} Confirm karne ke liye "Haan" likhein.`,
        hi: `कृपया पुष्टि करें: आपका ${shipment.brand} ऑर्डर (${shipment.awb}) ${dateText}, ${slotText} को दोबारा भेजें?${notice} पुष्टि के लिए "हाँ" लिखें।`,
        ta: `தயவுசெய்து உறுதிப்படுத்தவும்: உங்கள் ${shipment.brand} ஆர்டர் (${shipment.awb}) ${dateText}, ${slotText} மறு டெலிவரி செய்யலாமா?${notice} உறுதிப்படுத்த "ஆம்" என அனுப்பவும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, confirmText, 'confirm_reattempt') }] };
    }

    // ─── 12. OFF-TOPIC REDIRECT ───
    if (parsed.intent === 'off_topic') {
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conversationId,
        event_type: 'OFF_TOPIC_REDIRECT',
        detail: 'Steered off-topic query politely back to delivery.',
        actor: 'agent',
        metadata_json: null,
        created_at: this.nowIso(),
      });
      const reply = localized(lang, {
        en: `I can only help with your ${shipment.brand} delivery (${shipment.awb}). Would you like to schedule a re-attempt (day & slot), update your address, switch to prepaid, or cancel the order?`,
        hinglish: `Main sirf aapke ${shipment.brand} order (${shipment.awb}) ki delivery mein madad kar sakta hoon. Kya aap re-attempt slot book karna, address update karna, online payment, ya cancel karna chahte hain?`,
        hi: `मैं केवल आपके ${shipment.brand} ऑर्डर (${shipment.awb}) की डिलीवरी में मदद कर सकता हूँ। क्या आप नया समय चुनना, पता अपडेट करना, ऑनलाइन भुगतान या ऑर्डर रद्द करना चाहेंगे?`,
        ta: `என்னால் உங்கள் ${shipment.brand} ஆர்டர் (${shipment.awb}) டெலிவரிக்கு மட்டுமே உதவ முடியும். புதிய நேரம், முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது ரத்து செய்ய விரும்புகிறீர்களா?`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, reply, 'redirect') }] };
    }

    // ─── 13. UNCLEAR -> HELPFUL CLARIFICATION ───
    const clarify = localized(lang, {
      en: `Sorry, I didn't quite catch that. For order ${shipment.awb}, please share: (1) preferred day & slot (morning/afternoon/evening), (2) corrected address with landmark & 6-digit pincode, (3) "pay online" for a prepaid link, or (4) "cancel" to return it.`,
      hinglish: `Maaf kijiye, main samajh nahi paaya. Order ${shipment.awb} ke liye batayein: (1) naya din & slot (subah/dopahar/shaam), (2) sahi address, landmark aur 6-digit pincode, (3) "online pay" prepaid link ke liye, ya (4) "cancel".`,
      hi: `माफ़ कीजिए, मैं समझ नहीं पाया। ऑर्डर ${shipment.awb} के लिए बताएं: (1) नया दिन व समय (सुबह/दोपहर/शाम), (2) सही पता, लैंडमार्क और पिनकोड, (3) ऑनलाइन भुगतान लिंक, या (4) रद्द करना।`,
      ta: `மன்னிக்கவும், புரியவில்லை. ஆர்டர் ${shipment.awb} க்கு: (1) புதிய நாள் & நேரம் (காலை/மதியம்/மாலை), (2) சரியான முகவரி & 6 இலக்க பின்கோடு, (3) ஆன்லைன் கட்டணம், அல்லது (4) ரத்து எனத் தெரிவிக்கவும்.`,
    });
    return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conversationId, lang, clarify, 'clarify') }] };
  }

  private async verifyPincode(pincode: string, tms: TmsClient | null): Promise<TmsPincodeResult> {
    const clean = pincode.trim();
    if (!/^[1-9]\d{5}$/.test(clean)) {
      return { pincode: clean, valid: false, serviceable: false };
    }
    if (!tms) {
      // Offline demo fallback (accepts valid 6-digit pincodes except known dummy 999999/000000)
      return { pincode: clean, valid: true, serviceable: clean !== '999999' && !clean.startsWith('0') };
    }
    try {
      return await tms.checkPincode(clean);
    } catch {
      // Fail closed safely if TMS pincode check fails!
      return { pincode: clean, valid: false, serviceable: false };
    }
  }

  private async executePendingProposal(
    conv: ConversationRecord,
    shipment: ShipmentRecord,
    pending: PendingProposal,
    lang: Language,
    tms: TmsClient | null,
    brandCfg: BrandConfig
  ): Promise<{ messages: AgentReply[] }> {
    const now = this.nowIso();
    const tenantId = conv.tenant_id || 'demo';

    // Re-check brand policy right before mutating TMS!
    if (!brandCfg.allowedActions.includes(pending.action)) {
      this.db.updateConversation(conv.id, { status: 'handed_to_ops', pending_proposal_json: null });
      const reply = localized(lang, {
        en: `This action (${pending.action}) is disabled for ${shipment.brand}. I've escalated your order to our ops team.`,
        hinglish: `Yeh action (${pending.action}) ${shipment.brand} ke liye band hai. Maine ops team ko forward kar diya hai.`,
        hi: `यह कार्रवाई (${pending.action}) ${shipment.brand} के लिए उपलब्ध नहीं है। मैंने ऑप्स टीम को सूचित कर दिया है।`,
        ta: `இந்த செயல் (${pending.action}) ${shipment.brand} க்கு இல்லை. குழுவிற்கு மாற்றியுள்ளேன்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conv.id, lang, reply, 'brand_policy_blocked') }] };
    }

    try {
      if (pending.action === 'reattempt' && pending.date && pending.slot) {
        let writeNote = 'demo (no TMS key)';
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
          write_error: null,
          resolved_at: now,
        });
        this.db.addTimelineEvent({
          awb: shipment.awb,
          tenant_id: tenantId,
          conversation_id: conv.id,
          event_type: 'REATTEMPT_SCHEDULED',
          detail: `${pending.date} (${pending.slot}) — ${writeNote}`,
          actor: 'agent',
          metadata_json: JSON.stringify({ date: pending.date, slot: pending.slot }),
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
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conv.id, lang, reply, 'reattempt_done') }] };
      }

      if (pending.action === 'address_update' && pending.line1 && pending.landmark && pending.pincode) {
        let writeNote = 'demo (no TMS key)';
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
          write_error: null,
          resolved_at: now,
        });
        this.db.addTimelineEvent({
          awb: shipment.awb,
          tenant_id: tenantId,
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
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conv.id, lang, reply, 'address_done') }] };
      }

      if (pending.action === 'prepaid') {
        let paymentLink = `https://pay.dellivery.example/${shipment.awb}`;
        let writeNote = 'demo (no TMS key)';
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
          write_error: null,
          resolved_at: now,
        });
        this.db.addTimelineEvent({
          awb: shipment.awb,
          tenant_id: tenantId,
          conversation_id: conv.id,
          event_type: 'PAYMENT_LINK_INITIATED',
          detail: `Prepaid payment link initiated (payment pending, not yet paid) — ${writeNote}`,
          actor: 'agent',
          metadata_json: JSON.stringify({ payment_link: paymentLink, status: 'PREPAID_PENDING' }),
          created_at: now,
        });
        const reply = localized(lang, {
          en: `Your order ${shipment.awb} is now set to prepaid pending. Please complete your payment of ₹${shipment.cod_amount} here: ${paymentLink}\n(Payment is pending until completed; once paid, delivery will proceed.)`,
          hinglish: `Aapka order ${shipment.awb} prepaid pending par set ho gaya hai. Kripya ₹${shipment.cod_amount} yahan pay karein: ${paymentLink}\n(Payment complete hone par hi order prepaid maana jayega.)`,
          hi: `आपका ऑर्डर ${shipment.awb} प्रीपेड पेंडिंग में सेट हो गया है। कृपया ₹${shipment.cod_amount} यहाँ भुगतान करें: ${paymentLink}\n(भुगतान पूरा होने पर ही ऑर्डर प्रीपेड माना जाएगा।)`,
          ta: `உங்கள் ஆர்டர் ${shipment.awb} ஆன்லைன் கட்டண நிலுவைக்கு (PREPAID_PENDING) மாற்றப்பட்டது. ₹${shipment.cod_amount} செலுத்தவும்: ${paymentLink}`,
        });
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conv.id, lang, reply, 'prepaid_done') }] };
      }

      if (pending.action === 'rto') {
        const reason = pending.rtoReason || 'customer_refused';
        let writeNote = 'demo (no TMS key)';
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
          write_error: null,
          resolved_at: now,
        });
        this.db.addTimelineEvent({
          awb: shipment.awb,
          tenant_id: tenantId,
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
        return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conv.id, lang, reply, 'rto_done') }] };
      }
    } catch (err: any) {
      // NEVER claim shipment was updated when TMS write fails!
      const errMsg = maskPii(err?.message || 'TMS unavailable');
      this.db.updateConversation(conv.id, {
        status: 'handed_to_ops',
        write_error: errMsg,
      });
      this.db.addTimelineEvent({
        awb: shipment.awb,
        tenant_id: tenantId,
        conversation_id: conv.id,
        event_type: 'TMS_WRITE_FAILED_ESCALATED',
        detail: `Could not confirm ${pending.action} in TMS (${errMsg}); preserved proposal & escalated to ops.`,
        actor: 'system',
        metadata_json: JSON.stringify({ action: pending.action }),
        created_at: this.nowIso(),
      });
      const reply = localized(lang, {
        en: `I'm sorry — I couldn't confirm this update with our delivery system right now, so I have NOT marked it complete. Our ops team has been alerted to finalize it safely for you.`,
        hinglish: `Maaf kijiye — abhi delivery system mein update confirm nahi ho paaya, isliye maine ise complete mark NAHI kiya hai. Hamari ops team isse turant finalize karegi.`,
        hi: `माफ़ कीजिए — अभी डिलीवरी सिस्टम में यह अपडेट कन्फर्म नहीं हो पाया, इसलिए मैंने इसे पूरा मार्क नहीं किया है। हमारी ऑप्स टीम इसे जल्द पूरा करेगी।`,
        ta: `மன்னிக்கவும் — டெலிவரி சிஸ்டத்தில் மாற்றம் உறுதி செய்யப்படவில்லை. எங்கள் குழு இதைப் பாதுகாப்பாக முடிக்கும்.`,
      });
      return { messages: [{ text: this.finalizeAgentReply(shipment, tenantId, conv.id, lang, reply, 'write_failed') }] };
    }

    return { messages: [] };
  }

  /**
   * Sends the single allowed reminder when a customer hasn't replied.
   * Uses atomic DB claim so concurrent schedulers or restarts NEVER send duplicate reminders!
   */
  sendReminder(conversationId: string): { sent: boolean; message?: string; reason?: string } {
    const conv = this.db.getConversation(conversationId);
    if (!conv) return { sent: false, reason: 'not_found' };
    if (conv.opted_out || conv.status === 'opted_out') return { sent: false, reason: 'opted_out' };
    if (conv.human_takeover) return { sent: false, reason: 'human_takeover' };
    if (conv.reminder_sent) return { sent: false, reason: 'already_reminded_max_1' };

    const shipment = this.db.getShipment(conv.awb);
    if (!shipment) return { sent: false, reason: 'shipment_not_found' };
    const brandCfg = this.db.getBrandConfig(shipment.brand);
    if (brandCfg.maxReminders <= 0) return { sent: false, reason: 'reminders_disabled_for_brand' };

    const now = this.nowIso();
    const claimed = this.db.claimReminder(conv.id, now);
    if (!claimed) return { sent: false, reason: 'already_claimed_or_ineligible' };

    const tenantId = conv.tenant_id || 'demo';
    const text = this.finalizeAgentReply(
      shipment,
      tenantId,
      conv.id,
      conv.language,
      buildReminderMessage(shipment, conv.language),
      'reminder'
    );
    this.db.addTimelineEvent({
      awb: shipment.awb,
      tenant_id: tenantId,
      conversation_id: conv.id,
      event_type: 'REMINDER_SENT',
      detail: 'Sent 1/1 polite reminder (atomic claim; no-spam policy).',
      actor: 'agent',
      metadata_json: null,
      created_at: now,
    });
    return { sent: true, message: text };
  }

  handoffToOps(conversationId: string, reason = 'No reply after 1 reminder'): boolean {
    const conv = this.db.getConversation(conversationId);
    if (!conv || conv.opted_out || conv.human_takeover) return false;
    const now = this.nowIso();
    this.db.updateConversation(conv.id, { status: 'handed_to_ops' });
    this.db.addTimelineEvent({
      awb: conv.awb,
      tenant_id: conv.tenant_id || 'demo',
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
   * Bonus: Outbound voice call escalation.
   * Uses real Twilio ONLY when ENABLE_REAL_VOICE=true + credentials + consented test allowlist;
   * otherwise runs clearly labeled simulated_demo mode!
   */
  async triggerOutboundVoiceCall(conversationId: string) {
    const conv = this.db.getConversation(conversationId);
    if (!conv) throw new Error('Conversation not found');
    if (conv.opted_out || conv.status === 'opted_out') throw new Error('Cannot call opted-out customer');
    const shipment = this.db.getShipment(conv.awb);
    if (!shipment) throw new Error('Shipment not found');
    const brandCfg = this.db.getBrandConfig(shipment.brand);
    if (!brandCfg.enableVoiceEscalation) {
      throw new Error(`Voice escalation is disabled for brand ${shipment.brand}`);
    }

    const { transcript, spokenText, durationSec } = buildVoiceCallScript(shipment, conv.language);
    const providerRes = await initiateTwilioVoiceCall({
      toPhone: shipment.customer_phone,
      awb: shipment.awb,
      brand: shipment.brand,
      language: conv.language,
      message: spokenText,
    });

    const callId = `vc_${crypto.randomBytes(4).toString('hex')}`;
    const now = this.nowIso();
    const record = {
      id: callId,
      conversation_id: conv.id,
      awb: conv.awb,
      language: conv.language,
      mode: providerRes.mode,
      status: providerRes.status,
      provider_call_sid: providerRes.providerCallSid || null,
      transcript: providerRes.error ? `${transcript} [Provider note: ${providerRes.error}]` : transcript,
      duration_sec: durationSec,
      cost_inr: providerRes.mode === 'twilio_real' ? config.cost.voiceCallInr : 0,
      created_at: now,
    };
    this.db.addVoiceCall(record);
    this.db.updateConversation(conv.id, {
      voice_call_triggered: 1,
      cost_inr: Number(((conv.cost_inr || 0) + record.cost_inr).toFixed(2)),
    });
    this.db.addTimelineEvent({
      awb: shipment.awb,
      tenant_id: conv.tenant_id || 'demo',
      conversation_id: conv.id,
      event_type: providerRes.mode === 'twilio_real' ? 'VOICE_CALL_REAL' : 'VOICE_CALL_SIMULATED',
      detail: `${providerRes.mode === 'twilio_real' ? 'Twilio real call' : 'Simulated demo voice call'} (${providerRes.status}, ${conv.language})`,
      actor: 'agent',
      metadata_json: JSON.stringify({ call_id: callId, mode: providerRes.mode, sid: providerRes.providerCallSid || null }),
      created_at: now,
    });
    return record;
  }
}
