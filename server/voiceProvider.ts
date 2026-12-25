import { config } from './config.js';
import { Language } from './brandConfig.js';

export interface VoiceCallAttemptResult {
  mode: 'simulated_demo' | 'twilio_real';
  status: 'completed' | 'initiated' | 'failed';
  providerCallSid?: string | null;
  error?: string;
}

/**
 * Bonus: Optional real outbound voice integration using Twilio Voice REST API.
 * - Strictly gated by ENABLE_REAL_VOICE=true + valid Twilio credentials + consented test phone allowlist.
 * - Never claims a simulated call is a real outbound PSTN call!
 */
export async function initiateTwilioVoiceCall(params: {
  toPhone: string;
  awb: string;
  brand: string;
  language: Language;
  message: string;
}): Promise<VoiceCallAttemptResult> {
  if (!config.enableRealVoice) {
    return { mode: 'simulated_demo', status: 'completed', providerCallSid: null };
  }

  if (!config.twilioAccountSid || !config.twilioAuthToken || !config.twilioFromNumber) {
    return {
      mode: 'twilio_real',
      status: 'failed',
      error: 'Twilio credentials missing (set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER)',
    };
  }

  const normalized = normalizeIndianPhone(params.toPhone);
  if (!config.allowedVoiceTestNumbers.includes(normalized) && !config.allowedVoiceTestNumbers.includes(params.toPhone)) {
    return {
      mode: 'twilio_real',
      status: 'failed',
      error: 'Destination phone is not in ALLOWED_VOICE_TEST_NUMBERS consented allowlist',
    };
  }

  const voiceLang = params.language === 'hi' ? 'hi-IN' : params.language === 'ta' ? 'ta-IN' : 'en-IN';
  const twiml = `<Response><Say language="${voiceLang}">${escapeXml(params.message)}</Say></Response>`;

  try {
    const auth = Buffer.from(`${config.twilioAccountSid}:${config.twilioAuthToken}`).toString('base64');
    const body = new URLSearchParams({
      To: normalized,
      From: config.twilioFromNumber,
      Twiml: twiml,
    });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.twilioAccountSid)}/Calls.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(10_000),
      }
    );
    const data: any = await res.json();
    if (!res.ok) {
      return { mode: 'twilio_real', status: 'failed', error: data?.message || `Twilio HTTP ${res.status}` };
    }
    return {
      mode: 'twilio_real',
      status: 'initiated',
      providerCallSid: data?.sid || null,
    };
  } catch (err: any) {
    return { mode: 'twilio_real', status: 'failed', error: err?.message || 'Twilio call error' };
  }
}

function normalizeIndianPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.startsWith('91') && digits.length === 12) return `+${digits}`;
  return phone.startsWith('+') ? phone : `+${digits}`;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function isRealVoiceConfigured(): boolean {
  return (
    config.enableRealVoice &&
    Boolean(config.twilioAccountSid && config.twilioAuthToken && config.twilioFromNumber)
  );
}
