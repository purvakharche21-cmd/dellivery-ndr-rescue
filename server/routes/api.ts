import { Router } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { AppDatabase, stripConversationSecrets } from '../db.js';
import { AgentOrchestrator } from '../agent.js';
import { TmsClient, TmsNdrEvent } from '../tmsClient.js';
import { NdrPoller } from '../poller.js';
import { runEvalHarness, EvalSummary } from '../evalHarness.js';
import { maskPii, sanitizeOutboundReply } from '../safety.js';
import { config, tenantIdFromKey } from '../config.js';
import { BrandConfig } from '../brandConfig.js';
import { isRealVoiceConfigured } from '../voiceProvider.js';
import {
  AuthUser,
  createSessionToken,
  loadOperatorUsers,
  requireRole,
  resolveSessionUser,
  verifyPassword,
} from '../auth.js';

let cachedEvalSummary: EvalSummary | null = null;

function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  const clean = phone.replace(/\s+/g, '');
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, 2)}******${clean.slice(-2)}`;
}

function paramStr(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0] || '';
  return val || '';
}

export function createApiRouter(db: AppDatabase, orchestrator: AgentOrchestrator, poller?: NdrPoller): Router {
  const router = Router();
  const ndrPoller = poller || new NdrPoller(db, orchestrator);
  const operatorUsers = loadOperatorUsers();

  const authReadAll = requireRole(db, ['ops_lead', 'desk_agent', 'brand_viewer']);
  const authDesk = requireRole(db, ['ops_lead', 'desk_agent']);
  const authLead = requireRole(db, ['ops_lead']);

  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      evalHooksEnabled: config.enableEvalHooks,
      requireOpsAuth: config.requireOpsAuth,
      tmsBaseUrl: config.tmsBaseUrl,
      hasDefaultTmsKey: Boolean(config.tmsApiKey),
      pollerEnabled: config.enableTmsPoller,
      realVoiceConfigured: isRealVoiceConfigured(),
      persistenceMode: db.dbPath === ':memory:' ? 'in-memory' : 'sqlite-local',
      llmFallback: config.geminiApiKey ? `gemini:${config.geminiModel}` : config.openaiApiKey ? `openai:${config.openaiModel}` : 'deterministic-only',
      uptimeSec: Math.floor(process.uptime()),
    });
  });

  // ─── Authentication (scrypt + opaque expiring SQLite sessions) ───
  router.post('/auth/login', (req, res) => {
    const schema = z.object({ email: z.string().email(), password: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email and password required' });
      return;
    }
    const user = operatorUsers.find((u) => u.email.toLowerCase() === parsed.data.email.toLowerCase());
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }
    const session = createSessionToken(db, user);
    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: { email: user.email, name: user.name, role: user.role, brand: user.brand || null },
    });
  });

  router.post('/auth/logout', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const m = authHeader.match(/^Bearer\s+([A-Za-z0-9._-]+)$/i);
    if (m) {
      db.deleteSession(crypto.createHash('sha256').update(m[1]).digest('hex'));
    }
    res.json({ ok: true });
  });

  router.get('/auth/me', (req, res) => {
    const user = resolveSessionUser(db, req);
    res.json({ user, requireOpsAuth: config.requireOpsAuth });
  });

  // ─── Metrics (brand-scoped for brand_viewer!) ───
  router.get('/metrics', authReadAll, (req, res) => {
    const user = (req as any).authUser as AuthUser;
    const brandFilter = user.role === 'brand_viewer' ? user.brand || '__NONE__' : undefined;
    res.json(db.getMetrics(brandFilter));
  });

  // ─── Conversations (Ops Console M5) ───
  router.get('/conversations', authReadAll, (req, res) => {
    const user = (req as any).authUser as AuthUser;
    const isDemoBypass = Boolean((req as any).isDemoBypass);
    // NEVER allow unauthenticated/anonymous or brand_viewer users to disable PII masking!
    const canUnmask = !isDemoBypass && (user.role === 'ops_lead' || user.role === 'desk_agent');
    const mask = req.query.mask === 'false' && canUnmask ? false : true;

    const requestedBrand = typeof req.query.brand === 'string' ? req.query.brand : undefined;
    const effectiveBrand = user.role === 'brand_viewer' ? user.brand || '__NONE__' : requestedBrand;

    const rows = db.listConversations({
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      reason: typeof req.query.reason === 'string' ? req.query.reason : undefined,
      language: typeof req.query.language === 'string' ? req.query.language : undefined,
      brand: effectiveBrand,
      source: typeof req.query.source === 'string' ? req.query.source : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 100,
    });
    const out = rows.map((r) => ({
      ...r,
      customer_phone: mask ? maskPhone(r.customer_phone) : r.customer_phone,
      address_line1: mask ? '[ADDRESS_REDACTED]' : r.address_line1,
      last_message: mask && r.last_message ? maskPii(r.last_message, { customerPhone: r.customer_phone }) : r.last_message,
    }));
    res.json({ conversations: out, piiMasked: mask });
  });

  router.get('/conversations/:id', authReadAll, (req, res) => {
    const user = (req as any).authUser as AuthUser;
    const isDemoBypass = Boolean((req as any).isDemoBypass);
    const conv = db.getConversation(paramStr(req.params.id));
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const shipment = db.getShipment(conv.awb);
    if (user.role === 'brand_viewer' && shipment?.brand !== user.brand) {
      res.status(403).json({ error: 'Forbidden: cannot access another brand shipment' });
      return;
    }

    const canUnmask = !isDemoBypass && (user.role === 'ops_lead' || user.role === 'desk_agent');
    const mask = req.query.mask === 'false' && canUnmask ? false : true;
    const messages = db.getMessages(conv.id).map((m) => (mask ? { ...m, text: m.masked_text } : m));
    const timeline = db.getTimeline(conv.awb, conv.tenant_id);
    const idempotency = db.getIdempotencyLogsForAwb(conv.awb, conv.tenant_id);
    const voiceCalls = db.getVoiceCallsForConversation(conv.id);

    const safeShipment = shipment && mask
      ? {
          ...shipment,
          customer_phone: maskPhone(shipment.customer_phone),
          address_line1: '[ADDRESS_REDACTED]',
        }
      : shipment;

    // ALWAYS strip tms_api_key from API responses!
    res.json({
      conversation: stripConversationSecrets(conv),
      shipment: safeShipment,
      messages,
      timeline,
      idempotency,
      voiceCalls,
      piiMasked: mask,
    });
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
        res.status(201).json({
          conversation_id: result.conversationId,
          awb: ndr.awb,
          shipment: shipment ? { ...shipment, customer_phone: maskPhone(shipment.customer_phone) } : null,
          messages: result.messages,
        });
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
        const shipment = db.getShipment(awb.trim());
        res.status(201).json({
          conversation_id: result.conversationId,
          awb: awb.trim(),
          shipment: shipment ? { ...shipment, customer_phone: maskPhone(shipment.customer_phone) } : null,
          messages: result.messages,
        });
        return;
      }

      const ndr = pickSampleNdr(reason_code, language, customer_name);
      const result = await orchestrator.startConversation({
        awb: ndr.awb,
        tmsApiKey: keyToUse || null,
        source: 'live',
        fallbackNdr: ndr,
      });
      const shipment = db.getShipment(ndr.awb);
      res.status(201).json({
        conversation_id: result.conversationId,
        awb: ndr.awb,
        shipment: shipment ? { ...shipment, customer_phone: maskPhone(shipment.customer_phone) } : null,
        messages: result.messages,
      });
    } catch (err: any) {
      res.status(502).json({ error: maskPii(err?.message || 'Failed to start conversation') });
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
      const result = await orchestrator.handleCustomerMessage(paramStr(req.params.id), parsed.data.text);
      const conv = db.getConversation(paramStr(req.params.id));
      const shipment = conv ? db.getShipment(conv.awb) : undefined;
      const messages = db.getMessages(paramStr(req.params.id));
      const timeline = conv ? db.getTimeline(conv.awb, conv.tenant_id) : [];
      res.json({
        replies: result.messages,
        conversation: conv ? stripConversationSecrets(conv) : null,
        shipment: shipment ? { ...shipment, customer_phone: maskPhone(shipment.customer_phone) } : null,
        messages,
        timeline,
      });
    } catch (err: any) {
      res.status(400).json({ error: maskPii(err?.message || 'Failed to handle message') });
    }
  });

  // ─── Human Takeover (Ops Console M5 — requires ops_lead or desk_agent) ───
  router.post('/conversations/:id/takeover', authDesk, (req, res) => {
    const user = (req as any).authUser as AuthUser;
    const conv = db.getConversation(paramStr(req.params.id));
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const enable = req.body?.enable !== false;

    // Legal compliance: opted-out conversations can NEVER be returned to AI outreach!
    if (!enable && conv.opted_out) {
      res.status(409).json({ error: 'Cannot return opted-out (STOP) conversation to AI.' });
      return;
    }

    const agentName = typeof req.body?.agent_name === 'string' && req.body.agent_name.trim()
      ? req.body.agent_name.trim()
      : user.name || 'NDR Desk';

    const nextStatus = enable
      ? 'human_takeover'
      : conv.pending_proposal_json
      ? 'awaiting_confirmation'
      : 'awaiting_reply';

    db.updateConversation(conv.id, {
      human_takeover: enable ? 1 : 0,
      taken_over_by: enable ? agentName : null,
      status: nextStatus,
    });
    db.addTimelineEvent({
      awb: conv.awb,
      tenant_id: conv.tenant_id,
      conversation_id: conv.id,
      event_type: enable ? 'HUMAN_TAKEOVER' : 'RETURNED_TO_AI',
      detail: enable ? `${agentName} took over (AI paused)` : `${agentName} returned control to AI (context preserved)`,
      actor: 'ops_human',
      metadata_json: JSON.stringify({ actorEmail: user.email }),
      created_at: new Date().toISOString(),
    });
    res.json({ conversation: stripConversationSecrets(db.getConversation(conv.id)!) });
  });

  router.post('/conversations/:id/ops-reply', authDesk, (req, res) => {
    const user = (req as any).authUser as AuthUser;
    const schema = z.object({ text: z.string().min(1), agent_name: z.string().optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Text required' });
      return;
    }
    const conv = db.getConversation(paramStr(req.params.id));
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    if (conv.opted_out) {
      res.status(409).json({ error: 'Customer opted out (STOP). Legal compliance blocks all outbound messages.' });
      return;
    }

    // Apply safety guardrails to MANUAL ops replies too (no discount/refund/compensation promises!)
    const safety = sanitizeOutboundReply(parsed.data.text, conv.language);
    if (safety.blocked) {
      db.addTimelineEvent({
        awb: conv.awb,
        tenant_id: conv.tenant_id,
        conversation_id: conv.id,
        event_type: 'OPS_REPLY_BLOCKED_POLICY',
        detail: `Manual reply blocked by safety policy (${safety.reason})`,
        actor: 'system',
        metadata_json: JSON.stringify({ actorEmail: user.email }),
        created_at: new Date().toISOString(),
      });
      res.status(422).json({
        error: `Safety guardrail blocked reply: ${safety.reason}. Do not promise discounts, refunds, compensation, or free delivery.`,
      });
      return;
    }

    const agentName = parsed.data.agent_name || conv.taken_over_by || user.name || 'Ops Desk';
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
      tenant_id: conv.tenant_id,
      conversation_id: conv.id,
      event_type: 'OPS_HUMAN_REPLY',
      detail: `${agentName} replied manually`,
      actor: 'ops_human',
      metadata_json: null,
      created_at: now,
    });
    res.json({ messages: db.getMessages(conv.id), conversation: stripConversationSecrets(db.getConversation(conv.id)!) });
  });

  // Trigger single reminder manually (atomic claim!)
  router.post('/conversations/:id/remind', authDesk, (req, res) => {
    const result = orchestrator.sendReminder(paramStr(req.params.id));
    if (!result.sent) {
      res.status(409).json({ error: result.reason });
      return;
    }
    res.json({ sent: true, message: result.message, conversation: stripConversationSecrets(db.getConversation(paramStr(req.params.id))!) });
  });

  // Trigger Bonus outbound voice call (real Twilio if ENABLE_REAL_VOICE=true, else clearly labeled simulated_demo!)
  router.post('/conversations/:id/voice-call', authDesk, async (req, res) => {
    try {
      const record = await orchestrator.triggerOutboundVoiceCall(paramStr(req.params.id));
      res.status(201).json({ call: record, conversation: stripConversationSecrets(db.getConversation(paramStr(req.params.id))!) });
    } catch (err: any) {
      res.status(400).json({ error: maskPii(err?.message || 'Failed to trigger voice call') });
    }
  });

  // ─── TMS Webhook Receiver & Full Paginated Sync ───
  router.post('/webhooks/tms', async (req, res) => {
    if (config.webhookSecret) {
      const supplied = String(req.headers['x-webhook-secret'] || '');
      if (supplied !== config.webhookSecret) {
        res.status(401).json({ error: 'Invalid webhook signature' });
        return;
      }
    }
    const event = req.body as Partial<TmsNdrEvent> & { event?: string; data?: TmsNdrEvent };
    const ndr = event?.data || (event as TmsNdrEvent);
    if (!ndr?.awb) {
      res.status(400).json({ error: 'Missing awb in webhook payload' });
      return;
    }
    try {
      const tenantId = tenantIdFromKey(config.tmsApiKey || null);
      const outcome = await ndrPoller.ingestOne(tenantId, ndr, config.tmsApiKey || null);
      res.status(outcome === 'deduped' ? 200 : 202).json({ status: outcome });
    } catch (err: any) {
      res.status(500).json({ error: maskPii(err?.message || 'Webhook processing failed') });
    }
  });

  router.post('/tms/sync', authLead, async (req, res) => {
    const apiKey = typeof req.body?.tms_api_key === 'string' && req.body.tms_api_key.trim()
      ? req.body.tms_api_key.trim()
      : config.tmsApiKey;
    const maxPages = Math.min(40, Math.max(1, Number(req.body?.max_pages || 1)));
    const perPage = Math.min(50, Math.max(1, Number(req.body?.per_page || 25)));
    if (!apiKey) {
      res.status(400).json({ error: 'Provide tms_api_key or set TMS_API_KEY env var' });
      return;
    }
    try {
      const summary = await ndrPoller.runCycle({ apiKey, maxPages, perPage });
      res.json(summary);
    } catch (err: any) {
      res.status(502).json({ error: maskPii(err?.message || 'TMS sync failed') });
    }
  });

  router.get('/tms/poller-status', authReadAll, (_req, res) => {
    const tenantId = tenantIdFromKey(config.tmsApiKey || null);
    res.json({ state: db.getPollerState(tenantId) || null, pollerEnabled: config.enableTmsPoller });
  });

  router.post('/tms/create-tenant', authLead, async (req, res) => {
    try {
      const apiKey = await createAutoSandboxKey(req.body?.name);
      res.status(201).json({ api_key: apiKey, tms_base_url: config.tmsBaseUrl });
    } catch (err: any) {
      res.status(502).json({ error: maskPii(err?.message || 'Could not create sandbox tenant') });
    }
  });

  // ─── Brand Config (G2 — brand_viewer sees only own brand; ops_lead edits) ───
  router.get('/brands', authReadAll, (req, res) => {
    const user = (req as any).authUser as AuthUser;
    const all = db.listBrandConfigs();
    const filtered = user.role === 'brand_viewer' ? all.filter((b) => b.brand === user.brand) : all;
    res.json({ brands: filtered });
  });

  router.put('/brands/:brand', authLead, (req, res) => {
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
    const cfg: BrandConfig = { brand: decodeURIComponent(paramStr(req.params.brand)), ...parsed.data };
    db.saveBrandConfig(cfg);
    res.json({ brand: cfg });
  });

  // ─── Eval Harness (G1) ───
  router.get('/eval-harness/latest', authReadAll, (_req, res) => {
    res.json({ summary: cachedEvalSummary });
  });

  router.post('/eval-harness/run', authDesk, async (_req, res) => {
    try {
      cachedEvalSummary = await runEvalHarness();
      res.json({ summary: cachedEvalSummary });
    } catch (err: any) {
      res.status(500).json({ error: maskPii(err?.message || 'Eval harness failed') });
    }
  });

  // ─── Safety / Masked LLM Audit Log (ops_lead only!) ───
  router.get('/audit/llm', authLead, (_req, res) => {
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
