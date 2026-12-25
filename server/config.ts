import crypto from 'node:crypto';
import dotenv from 'dotenv';
dotenv.config();

const generatedEphemeralSecret = crypto.randomBytes(32).toString('hex');

export function tenantIdFromKey(apiKey: string | null | undefined): string {
  if (!apiKey || !apiKey.trim()) return 'demo';
  return 't_' + crypto.createHash('sha256').update(apiKey.trim()).digest('hex').slice(0, 12);
}

export function hashPhone(phone: string | null | undefined): string {
  const digits = (phone || '').replace(/\D/g, '').slice(-10);
  if (digits.length < 6) return '';
  return crypto.createHash('sha256').update(`phone_v1:${digits}`).digest('hex').slice(0, 24);
}

export const config = {
  port: Number(process.env.PORT || 3001),
  nodeEnv: process.env.NODE_ENV || 'development',
  dbPath: process.env.DB_PATH || '',
  tmsBaseUrl: (process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/+$/, ''),
  tmsApiKey: process.env.TMS_API_KEY || '',
  // Default disabled unless explicitly enabled via env flag (render.yaml sets ENABLE_EVAL_HOOKS=true)
  enableEvalHooks: (process.env.ENABLE_EVAL_HOOKS || 'false').toLowerCase() === 'true',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  enableTmsPoller: (process.env.ENABLE_TMS_POLLER || 'false').toLowerCase() === 'true',
  tmsPollIntervalSeconds: Math.max(30, Number(process.env.TMS_POLL_INTERVAL_SECONDS || 120)),
  reminderDelaySeconds: Math.max(5, Number(process.env.REMINDER_DELAY_SECONDS || 120)),
  opsHandoffDelaySeconds: Math.max(10, Number(process.env.OPS_HANDOFF_DELAY_SECONDS || 300)),
  requireOpsAuth: (process.env.REQUIRE_OPS_AUTH || 'false').toLowerCase() === 'true',
  opsSessionSecret: process.env.OPS_SESSION_SECRET || generatedEphemeralSecret,
  opsSessionTtlHours: Math.max(1, Number(process.env.OPS_SESSION_TTL_HOURS || 12)),
  webhookSecret: process.env.TMS_WEBHOOK_SECRET || '',
  // Optional real outbound voice integration (Twilio) — disabled unless explicitly configured & approved
  enableRealVoice: (process.env.ENABLE_REAL_VOICE || 'false').toLowerCase() === 'true',
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID || '',
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN || '',
  twilioFromNumber: process.env.TWILIO_FROM_NUMBER || '',
  allowedVoiceTestNumbers: (process.env.ALLOWED_VOICE_TEST_NUMBERS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  cost: {
    waTemplateInr: Number(process.env.WA_TEMPLATE_COST_INR || 0.8),
    waSessionMsgInr: Number(process.env.WA_SESSION_MSG_COST_INR || 0.0),
    infraPerConvInr: Number(process.env.INFRA_COST_PER_CONV_INR || 0.05),
    voiceCallInr: Number(process.env.VOICE_CALL_COST_INR || 1.8),
    geminiPer1kInputInr: 0.0085,
    geminiPer1kOutputInr: 0.034,
  },
};
