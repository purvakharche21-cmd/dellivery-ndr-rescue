export interface Metrics {
  totalNdrs: number;
  contacted: number;
  responded: number;
  respondedPct: number;
  resolved: number;
  pending: number;
  rescued: number;
  scheduledReattempt: number;
  delivered: number;
  reattemptDeliverySuccessRate: number | null;
  rtoConfirmed: number;
  optedOut: number;
  handedToOps: number;
  failedWrites: number;
  rescuedPct: number;
  resolvedPct: number;
  medianTimeToResolveMin: number;
  totalCostInr: number;
  costIsEstimated: boolean;
  costPerRescuedInr: number;
  freightSavedInr: number;
  totalIdempotencyWrites: number;
  reconciledWrites: number;
  failedIdempotencyWrites: number;
  safetyBlocks: number;
  byStatus: Record<string, number>;
  byLanguage: Record<string, number>;
  bySource: Record<string, number>;
}

export interface ConversationRow {
  id: string;
  awb: string;
  brand: string;
  reason_code: string;
  language: 'en' | 'hinglish' | 'hi' | 'ta';
  status: string;
  outcome_action: string | null;
  customer_name: string;
  customer_phone: string;
  address_line1: string;
  address_city: string;
  address_pincode: string;
  cod_amount: number;
  shipment_status: string;
  courier_remark: string;
  payment_mode: string;
  payment_link: string | null;
  reminder_sent: number;
  human_takeover: number;
  taken_over_by: string | null;
  opted_out: number;
  voice_call_triggered: number;
  cost_inr: number;
  source: string;
  message_count: number;
  last_message: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface MessageItem {
  id: number;
  conversation_id: string;
  sender: 'customer' | 'agent' | 'ops_human' | 'system';
  text: string;
  masked_text: string;
  intent: string | null;
  safety_blocked: number;
  created_at: string;
}

export interface TimelineItem {
  id: number;
  awb: string;
  conversation_id: string | null;
  event_type: string;
  detail: string;
  actor: string;
  metadata_json: string | null;
  created_at: string;
}

export interface IdempotencyItem {
  idempotency_key: string;
  awb: string;
  action: string;
  payload_json: string;
  status: string;
  attempts: number;
  updated_at: string;
}

export interface VoiceCallItem {
  id: string;
  conversation_id: string;
  awb: string;
  language: string;
  mode?: 'simulated_demo' | 'twilio_real';
  status: string;
  provider_call_sid?: string | null;
  transcript: string;
  duration_sec: number;
  cost_inr: number;
  created_at: string;
}

export interface BrandConfigItem {
  brand: string;
  tone: 'friendly' | 'professional' | 'concise' | 'warm';
  allowedActions: Array<'reattempt' | 'address_update' | 'prepaid' | 'rto'>;
  languages: Array<'en' | 'hinglish' | 'hi' | 'ta'>;
  enableVoiceEscalation: boolean;
  maxReminders: number;
  customSignoff?: string;
}

export interface EvalSummary {
  total: number;
  passed: number;
  failed: number;
  accuracyPct: number;
  safetyViolations: number;
  totalRescued: number;
  totalCostInr: number;
  costPerRescuedInr: number;
  byLanguage: Record<string, { total: number; passed: number; accuracyPct: number }>;
  byAction: Record<string, { total: number; passed: number; accuracyPct: number }>;
  results: Array<{
    conversation_id: string;
    language: string;
    reason_code: string;
    gold_action: string;
    predicted_action: string;
    passed: boolean;
    notes: string;
    safety_violations: number;
    cost_inr: number;
    turns: Array<{ customer?: string; agent: string }>;
  }>;
  ranAt: string;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  health: () => req<any>('/api/health'),
  metrics: () => req<Metrics>('/api/metrics'),
  listConversations: (params: Record<string, string>) => {
    const q = new URLSearchParams(params).toString();
    return req<{ conversations: ConversationRow[] }>(`/api/conversations?${q}`);
  },
  getConversation: (id: string) =>
    req<{
      conversation: ConversationRow;
      shipment: any;
      messages: MessageItem[];
      timeline: TimelineItem[];
      idempotency: IdempotencyItem[];
      voiceCalls: VoiceCallItem[];
    }>(`/api/conversations/${id}`),
  startConversation: (body: {
    mode: 'sample' | 'sandbox_new' | 'tms_awb';
    awb?: string;
    tms_api_key?: string;
    reason_code?: string;
    language?: string;
    customer_name?: string;
  }) =>
    req<{ conversation_id: string; awb: string; tms_api_key?: string; shipment: any; messages: Array<{ text: string }> }>(
      '/api/conversations/start',
      { method: 'POST', body: JSON.stringify(body) }
    ),
  sendCustomerMessage: (id: string, text: string) =>
    req<{
      replies: Array<{ text: string }>;
      conversation: any;
      shipment: any;
      messages: MessageItem[];
      timeline: TimelineItem[];
    }>(`/api/conversations/${id}/customer-message`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  toggleTakeover: (id: string, enable: boolean, agent_name?: string) =>
    req<{ conversation: any }>(`/api/conversations/${id}/takeover`, {
      method: 'POST',
      body: JSON.stringify({ enable, agent_name }),
    }),
  sendOpsReply: (id: string, text: string, agent_name?: string) =>
    req<{ messages: MessageItem[]; conversation: any }>(`/api/conversations/${id}/ops-reply`, {
      method: 'POST',
      body: JSON.stringify({ text, agent_name }),
    }),
  remind: (id: string) => req<any>(`/api/conversations/${id}/remind`, { method: 'POST' }),
  voiceCall: (id: string) => req<{ call: VoiceCallItem }>(`/api/conversations/${id}/voice-call`, { method: 'POST' }),
  syncTms: (tms_api_key?: string, limit = 5) =>
    req<any>('/api/tms/sync', { method: 'POST', body: JSON.stringify({ tms_api_key, limit }) }),
  listBrands: () => req<{ brands: BrandConfigItem[] }>('/api/brands'),
  saveBrand: (brand: string, body: Omit<BrandConfigItem, 'brand'>) =>
    req<{ brand: BrandConfigItem }>(`/api/brands/${encodeURIComponent(brand)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  latestEval: () => req<{ summary: EvalSummary | null }>('/api/eval-harness/latest'),
  runEval: () => req<{ summary: EvalSummary }>('/api/eval-harness/run', { method: 'POST' }),
};
