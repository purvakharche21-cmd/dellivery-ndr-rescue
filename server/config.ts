import dotenv from 'dotenv';
dotenv.config();

export const config = {
  port: Number(process.env.PORT || 3001),
  nodeEnv: process.env.NODE_ENV || 'development',
  tmsBaseUrl: (process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/+$/, ''),
  tmsApiKey: process.env.TMS_API_KEY || '',
  enableEvalHooks: (process.env.ENABLE_EVAL_HOOKS || 'true').toLowerCase() === 'true',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  enableTmsPoller: (process.env.ENABLE_TMS_POLLER || 'false').toLowerCase() === 'true',
  tmsPollIntervalSeconds: Math.max(30, Number(process.env.TMS_POLL_INTERVAL_SECONDS || 120)),
  reminderDelaySeconds: Math.max(5, Number(process.env.REMINDER_DELAY_SECONDS || 120)),
  opsHandoffDelaySeconds: Math.max(10, Number(process.env.OPS_HANDOFF_DELAY_SECONDS || 300)),
  requireOpsAuth: (process.env.REQUIRE_OPS_AUTH || 'false').toLowerCase() === 'true',
  opsSessionSecret: process.env.OPS_SESSION_SECRET || 'dellivery-ndr-dev-secret-2026',
  cost: {
    waTemplateInr: Number(process.env.WA_TEMPLATE_COST_INR || 0.8),
    waSessionMsgInr: Number(process.env.WA_SESSION_MSG_COST_INR || 0.0),
    infraPerConvInr: Number(process.env.INFRA_COST_PER_CONV_INR || 0.05),
    voiceCallInr: Number(process.env.VOICE_CALL_COST_INR || 1.8),
    geminiPer1kInputInr: 0.0085,
    geminiPer1kOutputInr: 0.034,
  },
};
