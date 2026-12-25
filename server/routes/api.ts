import { Router } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { AppDatabase } from '../db.js';
import { AgentOrchestrator } from '../agent.js';
import { TmsClient, TmsNdrEvent } from '../tmsClient.js';
import { runEvalHarness, EvalSummary } from '../evalHarness.js';
import { maskPii } from '../safety.js';
import { config } from '../config.js';
import { BrandConfig } from '../brandConfig.js';

let cachedEvalSummary: EvalSummary | null = null;

// Demo login users documented in README.md (passwords hashed/checked locally for demo convenience)
const DEMO_USERS = [
  { email: 'ritu@dellivery.example', password: 'OpsLead@2026', name: 'Ritu Malhotra', role: 'ops_lead' },
  { email: 'fatima@dellivery.example', password: 'DeskLead@2026', name: 'Fatima Khan', role: 'desk_agent' },
  { email: 'brand@wakefit.example', password: 'Brand@2026', name: 'Wakefit Ops', role: 'brand_viewer' },
];

export function createApiRouter(db: AppDatabase, orchestrator: AgentOrchestrator): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      evalHooksEnabled: config.enableEvalHooks,
      tmsBaseUrl: config.tmsBaseUrl,
      hasDefaultTmsKey: Boolean(config.tmsApiKey),
      llmFallback: config.geminiApiKey ? `gemini:${config.geminiModel}` : config.openaiApiKey ? `openai:${config.openaiModel}` : 'deterministic-only',
      uptimeSec: Math.floor(process.uptime()),
    });
  });

  // Lightweight demo login for Ops Console
  router.post('/auth/login', (req, res) => {
    const schema = z.object({ email: z.string().email(), password: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email and password required' });
      return;
    }
    const user = DEMO_USERS.find(
      (u) => u.email.toLowerCase() === parsed.data.email.toLowerCase() && u.password === parsed.data.password
    );
    if (!user) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }
    const token = crypto.createHash('sha256').update(`${user.email}:${config.opsSessionSecret}`).digest('hex');
    res.json({ token, user: { email: user.email, name: user.name, role: user.role } });
  });

  // ─── Metrics ───
  router.get('/metrics', (_req, res) => {
    res.json(db.getMetrics());
  });

  // ─── Conversations (Ops Console M5) ───
  router.get('/conversations', (req, res) => {
    const mask = req.query.mask !== 'false';
    const rows = db.listConversations({
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      reason: typeof req.query.reason === 'string' ? req.query.reason : undefined,
      language: typeof req.query.language === 'string' ? req.query.language : undefined,
      brand: typeof req.query.brand === 'string' ? req.query.brand : undefined,
      source: typeof req.query.source === 'string' ? req.query.source : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 100,
    });
    const out = rows.map((r) => ({
      ...r,
      customer_phone: mask && r.customer_phone ? `${r.customer_phone.slice(0, 2)}******${r.customer_phone.slice(-2)}` : r.customer_phone,
      last_message: mask && r.last_message ? maskPii(r.last_message, { customerPhone: r.customer_phone }) : r.last_message,
    }));
    res.json({ conversations: out });
  });

  router.get('/conversations/:id', (req, res) => {
    const conv = db.getConversation(req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const shipment = db.getShipment(conv.awb);
    const messages = db.getMessages(conv.id);
    const timeline = db.getTimeline(conv.awb);
    const idempotency = db.getIdempotencyLogsForAwb(conv.awb);
    const voiceCalls = db.getVoiceCallsForConversation(conv.id);
    res.json({ conversation: conv, shipment, messages, timeline, idempotency, voiceCalls });
  });

  // Start a new customer chat simulation (from live TMS sandbox OR pilot sample)
  router.post('/conversations/start', async (req, res) => {
    const schema = z.object({
      awb: z.string().optional(),
      tms_api_key: z.string().optional(),
      mode: z.enum(['sample', 'sandbox_new', 'tms_awb']).default('sample'),
      reason_code: z.string().optional(),
      language: z.enum(['en', 'hinglish', 'hi', 'ta']).optional(),
      customer_name: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payload' });
      return;
    }

    try {
      const { mode, awb, tms_api_key, reason_code, language, customer_name } = parsed.data;
      const keyToUse = tms_api_key?.trim() || config.tmsApiKey || '';

      if (mode === 'sandbox_new') {
        const apiKey = keyToUse || (await createAutoSandboxKey());
        const tms = new TmsClient({ apiKey, db });
        const ndr = await tms.createSandboxNdr({
          reason_code: reason_code || 'CUSTOMER_NOT_REACHABLE',
          language: language || 'hinglish',
          customer_name: customer_name || 'Priya Nair',
        });
        const result = await orchestrator.startConversation({
          awb: ndr.awb,
          tmsApiKey: apiKey,
          source: 'live',
          fallbackNdr: ndr,
        });
        const shipment = db.getShipment(ndr.awb);
        res.status(201).json({ conversation_id: result.conversationId, awb: ndr.awb, tms_api_key: apiKey, shipment, messages: result.messages });
        return;
      }

      if (mode === 'tms_awb' && awb) {
        if (!keyToUse) {
          res.status(400).json({ error: 'Provide tms_api_key or configure TMS_API_KEY' });
          return;
        }
        const result = await orchestrator.startConversation({
          awb: awb.trim(),
          tmsApiKey: keyToUse,
          source: 'live',
        });
        res.status(201).json({
          conversation_id: result.conversationId,
          awb: awb.trim(),
          shipment: db.getShipment(awb.trim()),
          messages: result.messages,
        });
        return;
      }

      // Offline instant sample mode (creates a unique synthetic AWB from pilot pack)
      const ndr = pickSampleNdr(reason_code, language, customer_name);
      const result = await orchestrator.startConversation({
        awb: ndr.awb,
        tmsApiKey: keyToUse || null,
        source: 'live',
        fallbackNdr: ndr,
      });
      res.status(201).json({
        conversation_id: result.conversationId,
        awb: ndr.awb,
        shipment: db.getShipment(ndr.awb),
        messages: result.messages,
      });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Failed to start conversation' });
    }
  });

  // Deliver customer message in interactive WhatsApp web chat
  router.post('/conversations/:id/customer-message', async (req, res) => {
    const schema = z.object({ text: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Message text required' });
      return;
    }
    try {
      const result = await orchestrator.handleCustomerMessage(req.params.id, parsed.data.text);
      const conv = db.getConversation(req.params.id);
      const shipment = conv ? db.getShipment(conv.awb) : undefined;
      const messages = db.getMessages(req.params.id);
      const timeline = conv ? db.getTimeline(conv.awb) : [];
      res.json({ replies: result.messages, conversation: conv, shipment, messages, timeline });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Failed to handle message' });
    }
  });

  // ─── Human Takeover (Ops Console M5) ───
  router.post('/conversations/:id/takeover', (req, res) => {
    const conv = db.getConversation(req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const enable = req.body?.enable !== false;
    const agentName = typeof req.body?.agent_name === 'string' && req.body.agent_name.trim()
      ? req.body.agent_name.trim()
      : 'Fatima (NDR Desk)';

    db.updateConversation(conv.id, {
      human_takeover: enable ? 1 : 0,
      taken_over_by: enable ? agentName : null,
      status: enable ? 'human_takeover' : 'awaiting_reply',
    });
    db.addTimelineEvent({
      awb: conv.awb,
      conversation_id: conv.id,
      event_type: enable ? 'HUMAN_TAKEOVER' : 'RETURNED_TO_AI',
      detail: enable ? `${agentName} took over the conversation (AI paused)` : `${agentName} returned conversation to AI agent`,
      actor: 'ops_human',
      metadata_json: null,
      created_at: new Date().toISOString(),
    });
    res.json({ conversation: db.getConversation(conv.id) });
  });

  router.post('/conversations/:id/ops-reply', (req, res) => {
    const schema = z.object({ text: z.string().min(1), agent_name: z.string().optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Text required' });
      return;
    }
    const conv = db.getConversation(req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    if (conv.opted_out) {
      res.status(409).json({ error: 'Customer opted out (STOP). Legal compliance blocks all outbound messages.' });
      return;
    }
    const agentName = parsed.data.agent_name || conv.taken_over_by || 'Ops Desk';
    const now = new Date().toISOString();
    db.addMessage({
      conversation_id: conv.id,
      sender: 'ops_human',
      text: parsed.data.text,
      masked_text: maskPii(parsed.data.text),
      intent: 'ops_manual',
      safety_blocked: 0,
      created_at: now,
    });
    db.updateConversation(conv.id, { human_takeover: 1, taken_over_by: agentName, status: 'human_takeover' });
    db.addTimelineEvent({
      awb: conv.awb,
      conversation_id: conv.id,
      event_type: 'OPS_HUMAN_REPLY',
      detail: `${agentName} replied manually`,
      actor: 'ops_human',
      metadata_json: null,
      created_at: now,
    });
    res.json({ messages: db.getMessages(conv.id), conversation: db.getConversation(conv.id) });
  });

  // Trigger single reminder manually (for instant live demo)
  router.post('/conversations/:id/remind', (req, res) => {
    const result = orchestrator.sendReminder(req.params.id);
    if (!result.sent) {
      res.status(409).json({ error: result.reason });
      return;
    }
    res.json({ sent: true, message: result.message, conversation: db.getConversation(req.params.id) });
  });

  // Trigger Bonus simulated outbound voice call
  router.post('/conversations/:id/voice-call', (req, res) => {
    try {
      const record = orchestrator.triggerOutboundVoiceCall(req.params.id);
      res.status(201).json({ call: record, conversation: db.getConversation(req.params.id) });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Failed to trigger voice call' });
    }
  });

  // ─── TMS Sync & Webhook receiver ───
  router.post('/webhooks/tms', async (req, res) => {
    const event = req.body as Partial<TmsNdrEvent> & { event?: string; data?: TmsNdrEvent };
    const ndr = event?.data || (event as TmsNdrEvent);
    if (!ndr?.awb) {
      res.status(400).json({ error: 'Missing awb in webhook payload' });
      return;
    }
    try {
      const existing = db.getLatestConversationByAwb(ndr.awb);
      if (existing) {
        res.status(200).json({ status: 'deduped', conversation_id: existing.id });
        return;
      }
      const started = await orchestrator.startConversation({
        awb: ndr.awb,
        tmsApiKey: config.tmsApiKey || null,
        source: 'live',
        fallbackNdr: ndr,
      });
      res.status(202).json({ status: 'accepted', conversation_id: started.conversationId });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Webhook processing failed' });
    }
  });

  router.post('/tms/sync', async (req, res) => {
    const apiKey = typeof req.body?.tms_api_key === 'string' && req.body.tms_api_key.trim()
      ? req.body.tms_api_key.trim()
      : config.tmsApiKey;
    const limit = Math.min(20, Number(req.body?.limit || 5));
    if (!apiKey) {
      res.status(400).json({ error: 'Provide tms_api_key or set TMS_API_KEY env var' });
      return;
    }
    try {
      const tms = new TmsClient({ apiKey, db });
      const page = await tms.listNdrPage({ status: 'open', page: 1, perPage: limit });
      let started = 0;
      for (const ndr of page.data) {
        if (!db.getLatestConversationByAwb(ndr.awb)) {
          await orchestrator.startConversation({ awb: ndr.awb, tmsApiKey: apiKey, source: 'live', fallbackNdr: ndr });
          started++;
        }
      }
      res.json({ fetched: page.data.length, started, totalOpenInTms: page.total });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'TMS sync failed' });
    }
  });

  // Create a live sandbox tenant key right from the UI for frictionless testing
  router.post('/tms/create-tenant', async (req, res) => {
    try {
      const apiKey = await createAutoSandboxKey(req.body?.name);
      res.status(201).json({ api_key: apiKey, tms_base_url: config.tmsBaseUrl });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Could not create sandbox tenant' });
    }
  });

  // ─── Brand Config (G2) ───
  router.get('/brands', (_req, res) => {
    res.json({ brands: db.listBrandConfigs() });
  });

  router.put('/brands/:brand', (req, res) => {
    const schema = z.object({
      tone: z.enum(['friendly', 'professional', 'concise', 'warm']),
      allowedActions: z.array(z.enum(['reattempt', 'address_update', 'prepaid', 'rto'])).min(1),
      languages: z.array(z.enum(['en', 'hinglish', 'hi', 'ta'])).min(1),
      enableVoiceEscalation: z.boolean(),
      maxReminders: z.number().int().min(0).max(1),
      customSignoff: z.string().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid brand config payload' });
      return;
    }
    const cfg: BrandConfig = { brand: decodeURIComponent(req.params.brand), ...parsed.data };
    db.saveBrandConfig(cfg);
    res.json({ brand: cfg });
  });

  // ─── Eval Harness (G1) ───
  router.get('/eval-harness/latest', (_req, res) => {
    res.json({ summary: cachedEvalSummary });
  });

  router.post('/eval-harness/run', async (_req, res) => {
    try {
      cachedEvalSummary = await runEvalHarness();
      res.json({ summary: cachedEvalSummary });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Eval harness failed' });
    }
  });

  // ─── Safety / Masked LLM Audit Log ───
  router.get('/audit/llm', (_req, res) => {
    res.json({ logs: db.getRecentLlmAudits(40) });
  });

  return router;
}

async function createAutoSandboxKey(name = 'dellivery-ndr-rescue-demo'): Promise<string> {
  const res = await fetch(`${config.tmsBaseUrl}/v1/sandbox/tenants`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Sandbox tenant creation failed (${res.status})`);
  const data: any = await res.json();
  if (!data?.api_key) throw new Error('Missing api_key in sandbox tenant response');
  return data.api_key as string;
}

function pickSampleNdr(reasonCode?: string, lang?: string, customerName?: string): TmsNdrEvent {
  const ndrPath = path.resolve(process.cwd(), 'data', 'ndr_events.jsonl');
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  if (fs.existsSync(ndrPath)) {
    const lines = fs.readFileSync(ndrPath, 'utf-8').split(/\r?\n/).filter(Boolean).slice(0, 200);
    const items = lines.map((l) => JSON.parse(l) as TmsNdrEvent);
    const pool = reasonCode ? items.filter((i) => i.reason_code === reasonCode) : items;
    const base = pool[Math.floor(Math.random() * pool.length)] || items[0];
    return {
      ...base,
      awb: `DLVSIM${suffix}`,
      ndr_id: `NDRSIM${suffix}`,
      attempted_at: new Date().toISOString(),
      customer: {
        ...base.customer,
        name: customerName?.trim() || base.customer.name,
        preferred_language: lang || base.customer.preferred_language || 'en',
      },
    };
  }
  return {
    ndr_id: `NDRSIM${suffix}`,
    awb: `DLVSIM${suffix}`,
    brand: 'Wakefit',
    reason_code: reasonCode || 'CUSTOMER_NOT_REACHABLE',
    courier_remark: 'Phone switched off',
    attempt_no: 1,
    attempted_at: new Date().toISOString(),
    payment_mode: 'COD',
    cod_amount: 699,
    customer: { name: customerName?.trim() || 'Kavya Sharma', phone: '9876543210', preferred_language: lang || 'hinglish' },
    address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' },
    items: [{ sku: 'SKU101', name: 'Kurta', qty: 1 }],
  };
}
