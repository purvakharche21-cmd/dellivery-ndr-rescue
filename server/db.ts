import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { BrandConfig, DEFAULT_BRAND_CONFIG, INITIAL_BRAND_CONFIGS, Language } from './brandConfig.js';
import { Slot } from './dateUtils.js';

const require = createRequire(import.meta.url);

export type ConversationStatus =
  | 'awaiting_reply'
  | 'reminded'
  | 'awaiting_confirmation'
  | 'collecting_address'
  | 'resolved_reattempt'
  | 'resolved_address'
  | 'resolved_prepaid'
  | 'resolved_rto'
  | 'opted_out'
  | 'closed_polite'
  | 'handed_to_ops'
  | 'human_takeover';

export type ReasonCode =
  | 'CUSTOMER_NOT_REACHABLE'
  | 'ADDRESS_ISSUE'
  | 'FUTURE_DELIVERY_REQUESTED'
  | 'CUSTOMER_REFUSED'
  | 'COD_NOT_READY'
  | string;

export interface PendingProposal {
  action: 'reattempt' | 'address_update' | 'prepaid' | 'rto';
  date?: string;
  slot?: Slot;
  rolledFromSunday?: boolean;
  note?: string;
  line1?: string;
  landmark?: string;
  city?: string;
  pincode?: string;
  rtoReason?: string;
}

export interface PartialAddress {
  line1?: string;
  landmark?: string;
  city?: string;
  pincode?: string;
  rejectedPincode?: string;
}

export interface ShipmentRecord {
  awb: string;
  ndr_id: string;
  brand: string;
  reason_code: ReasonCode;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: string;
  cod_amount: number;
  customer_name: string;
  customer_phone: string;
  preferred_language: string | null;
  address_line1: string;
  address_landmark: string | null;
  address_city: string;
  address_pincode: string;
  items_json: string;
  status: string;
  next_attempt_date: string | null;
  next_attempt_slot: string | null;
  payment_link: string | null;
  opted_out: number;
  source: 'tms' | 'eval' | 'demo';
  updated_at: string;
}

export interface ConversationRecord {
  id: string;
  awb: string;
  tms_api_key: string | null;
  language: Language;
  status: ConversationStatus;
  outcome_action: string | null;
  pending_proposal_json: string | null;
  partial_address_json: string | null;
  reminder_sent: number;
  reminder_sent_at: string | null;
  human_takeover: number;
  taken_over_by: string | null;
  opted_out: number;
  voice_call_triggered: number;
  llm_tokens_in: number;
  llm_tokens_out: number;
  cost_inr: number;
  source: 'live' | 'eval' | 'demo';
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface MessageRecord {
  id?: number;
  conversation_id: string;
  sender: 'customer' | 'agent' | 'ops_human' | 'system';
  text: string;
  masked_text: string;
  intent: string | null;
  safety_blocked: number;
  created_at: string;
}

export interface TimelineEvent {
  id?: number;
  awb: string;
  conversation_id: string | null;
  event_type: string;
  detail: string;
  actor: 'system' | 'agent' | 'customer' | 'ops_human' | 'tms';
  metadata_json: string | null;
  created_at: string;
}

export interface IdempotencyEntry {
  idempotency_key: string;
  awb: string;
  action: string;
  payload_json: string;
  status: 'PENDING' | 'SUCCEEDED' | 'SUCCEEDED_RECONCILED' | 'FAILED';
  response_json: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
}

export interface VoiceCallRecord {
  id: string;
  conversation_id: string;
  awb: string;
  language: Language;
  status: 'completed' | 'no_answer' | 'scheduled';
  transcript: string;
  duration_sec: number;
  cost_inr: number;
  created_at: string;
}

export interface LlmAuditEntry {
  id?: number;
  conversation_id: string;
  provider: string;
  model: string;
  masked_prompt: string;
  raw_response: string;
  tokens_in: number;
  tokens_out: number;
  cost_inr: number;
  created_at: string;
}

// SQLite wrapper using Node 22.5+ built-in node:sqlite (DatabaseSync)
class AppDatabase {
  private db: any;
  public readonly dbPath: string;

  constructor(dbPath?: string) {
    const dataDir = path.resolve(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = dbPath || path.join(dataDir, 'ndr_rescue.db');

    const { DatabaseSync } = require('node:sqlite');
    this.db = new DatabaseSync(this.dbPath);
    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA busy_timeout = 5000;');
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.seedBrandConfigs();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS shipments (
        awb TEXT PRIMARY KEY,
        ndr_id TEXT,
        brand TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        courier_remark TEXT,
        attempt_no INTEGER DEFAULT 1,
        attempted_at TEXT NOT NULL,
        payment_mode TEXT DEFAULT 'COD',
        cod_amount REAL DEFAULT 0,
        customer_name TEXT,
        customer_phone TEXT,
        preferred_language TEXT,
        address_line1 TEXT,
        address_landmark TEXT,
        address_city TEXT,
        address_pincode TEXT,
        items_json TEXT,
        status TEXT DEFAULT 'NDR',
        next_attempt_date TEXT,
        next_attempt_slot TEXT,
        payment_link TEXT,
        opted_out INTEGER DEFAULT 0,
        source TEXT DEFAULT 'tms',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        awb TEXT NOT NULL,
        tms_api_key TEXT,
        language TEXT DEFAULT 'en',
        status TEXT NOT NULL,
        outcome_action TEXT,
        pending_proposal_json TEXT,
        partial_address_json TEXT,
        reminder_sent INTEGER DEFAULT 0,
        reminder_sent_at TEXT,
        human_takeover INTEGER DEFAULT 0,
        taken_over_by TEXT,
        opted_out INTEGER DEFAULT 0,
        voice_call_triggered INTEGER DEFAULT 0,
        llm_tokens_in INTEGER DEFAULT 0,
        llm_tokens_out INTEGER DEFAULT 0,
        cost_inr REAL DEFAULT 0.85,
        source TEXT DEFAULT 'live',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        resolved_at TEXT,
        FOREIGN KEY (awb) REFERENCES shipments(awb)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        text TEXT NOT NULL,
        masked_text TEXT NOT NULL,
        intent TEXT,
        safety_blocked INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id)
      );

      CREATE TABLE IF NOT EXISTS timeline (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        awb TEXT NOT NULL,
        conversation_id TEXT,
        event_type TEXT NOT NULL,
        detail TEXT NOT NULL,
        actor TEXT NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS idempotency_log (
        idempotency_key TEXT PRIMARY KEY,
        awb TEXT NOT NULL,
        action TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        response_json TEXT,
        attempts INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS brand_configs (
        brand TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS voice_calls (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        awb TEXT NOT NULL,
        language TEXT NOT NULL,
        status TEXT NOT NULL,
        transcript TEXT NOT NULL,
        duration_sec INTEGER DEFAULT 0,
        cost_inr REAL DEFAULT 1.8,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS llm_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        masked_prompt TEXT NOT NULL,
        raw_response TEXT NOT NULL,
        tokens_in INTEGER DEFAULT 0,
        tokens_out INTEGER DEFAULT 0,
        cost_inr REAL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conv_awb ON conversations(awb);
      CREATE INDEX IF NOT EXISTS idx_conv_status ON conversations(status);
      CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_timeline_awb ON timeline(awb);
    `);
  }

  private seedBrandConfigs() {
    const stmt = this.db.prepare(
      'INSERT OR IGNORE INTO brand_configs (brand, config_json, updated_at) VALUES (?, ?, ?)'
    );
    const now = new Date().toISOString();
    for (const cfg of INITIAL_BRAND_CONFIGS) {
      stmt.run(cfg.brand, JSON.stringify(cfg), now);
    }
  }

  upsertShipment(s: ShipmentRecord) {
    this.db.prepare(`
      INSERT INTO shipments (
        awb, ndr_id, brand, reason_code, courier_remark, attempt_no, attempted_at,
        payment_mode, cod_amount, customer_name, customer_phone, preferred_language,
        address_line1, address_landmark, address_city, address_pincode, items_json,
        status, next_attempt_date, next_attempt_slot, payment_link, opted_out, source, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(awb) DO UPDATE SET
        status = excluded.status,
        payment_mode = excluded.payment_mode,
        address_line1 = excluded.address_line1,
        address_landmark = COALESCE(excluded.address_landmark, shipments.address_landmark),
        address_city = excluded.address_city,
        address_pincode = excluded.address_pincode,
        next_attempt_date = COALESCE(excluded.next_attempt_date, shipments.next_attempt_date),
        next_attempt_slot = COALESCE(excluded.next_attempt_slot, shipments.next_attempt_slot),
        payment_link = COALESCE(excluded.payment_link, shipments.payment_link),
        opted_out = MAX(shipments.opted_out, excluded.opted_out),
        updated_at = excluded.updated_at
    `).run(
      s.awb, s.ndr_id, s.brand, s.reason_code, s.courier_remark, s.attempt_no, s.attempted_at,
      s.payment_mode, s.cod_amount, s.customer_name, s.customer_phone, s.preferred_language,
      s.address_line1, s.address_landmark, s.address_city, s.address_pincode, s.items_json,
      s.status, s.next_attempt_date, s.next_attempt_slot, s.payment_link, s.opted_out, s.source, s.updated_at
    );
  }

  getShipment(awb: string): ShipmentRecord | undefined {
    return this.db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb) as ShipmentRecord | undefined;
  }

  updateShipmentFields(awb: string, patch: Partial<ShipmentRecord>) {
    const keys = Object.keys(patch).filter((k) => k !== 'awb');
    if (keys.length === 0) return;
    const setClause = keys.map((k) => `${k} = ?`).join(', ');
    const values = keys.map((k) => (patch as any)[k]);
    this.db.prepare(`UPDATE shipments SET ${setClause}, updated_at = ? WHERE awb = ?`).run(
      ...values,
      new Date().toISOString(),
      awb
    );
  }

  createConversation(c: ConversationRecord) {
    this.db.prepare(`
      INSERT INTO conversations (
        id, awb, tms_api_key, language, status, outcome_action,
        pending_proposal_json, partial_address_json, reminder_sent, reminder_sent_at,
        human_takeover, taken_over_by, opted_out, voice_call_triggered,
        llm_tokens_in, llm_tokens_out, cost_inr, source, created_at, updated_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      c.id, c.awb, c.tms_api_key, c.language, c.status, c.outcome_action,
      c.pending_proposal_json, c.partial_address_json, c.reminder_sent, c.reminder_sent_at,
      c.human_takeover, c.taken_over_by, c.opted_out, c.voice_call_triggered,
      c.llm_tokens_in, c.llm_tokens_out, c.cost_inr, c.source, c.created_at, c.updated_at, c.resolved_at
    );
  }

  getConversation(id: string): ConversationRecord | undefined {
    return this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConversationRecord | undefined;
  }

  getLatestConversationByAwb(awb: string): ConversationRecord | undefined {
    return this.db.prepare('SELECT * FROM conversations WHERE awb = ? ORDER BY created_at DESC LIMIT 1').get(awb) as ConversationRecord | undefined;
  }

  updateConversation(id: string, patch: Partial<ConversationRecord>) {
    const keys = Object.keys(patch).filter((k) => k !== 'id');
    if (keys.length === 0) return;
    const setClause = keys.map((k) => `${k} = ?`).join(', ');
    const values = keys.map((k) => (patch as any)[k]);
    this.db.prepare(`UPDATE conversations SET ${setClause}, updated_at = ? WHERE id = ?`).run(
      ...values,
      new Date().toISOString(),
      id
    );
  }

  listConversations(filters?: {
    status?: string;
    reason?: string;
    language?: string;
    brand?: string;
    source?: string;
    search?: string;
    limit?: number;
  }): Array<ConversationRecord & {
    brand: string;
    reason_code: string;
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
    attempted_at: string;
    message_count: number;
    last_message: string | null;
  }> {
    const where: string[] = [];
    const params: any[] = [];
    if (filters?.status && filters.status !== 'all') {
      if (filters.status === 'resolved') {
        where.push("c.status IN ('resolved_reattempt','resolved_address','resolved_prepaid','resolved_rto')");
      } else if (filters.status === 'active') {
        where.push("c.status IN ('awaiting_reply','reminded','awaiting_confirmation','collecting_address','human_takeover')");
      } else if (filters.status === 'needs_ops') {
        where.push("c.status IN ('handed_to_ops','human_takeover','closed_polite')");
      } else {
        where.push('c.status = ?');
        params.push(filters.status);
      }
    }
    if (filters?.reason && filters.reason !== 'all') {
      where.push('s.reason_code = ?');
      params.push(filters.reason);
    }
    if (filters?.language && filters.language !== 'all') {
      where.push('c.language = ?');
      params.push(filters.language);
    }
    if (filters?.brand && filters.brand !== 'all') {
      where.push('s.brand = ?');
      params.push(filters.brand);
    }
    if (filters?.source && filters.source !== 'all') {
      where.push('c.source = ?');
      params.push(filters.source);
    }
    if (filters?.search && filters.search.trim()) {
      const q = `%${filters.search.trim()}%`;
      where.push('(c.awb LIKE ? OR s.customer_name LIKE ? OR s.brand LIKE ? OR s.address_city LIKE ?)');
      params.push(q, q, q, q);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.min(200, filters?.limit || 100);
    return this.db.prepare(`
      SELECT
        c.id, c.awb, c.language, c.status, c.outcome_action, c.pending_proposal_json,
        c.partial_address_json, c.reminder_sent, c.reminder_sent_at, c.human_takeover,
        c.taken_over_by, c.opted_out, c.voice_call_triggered, c.llm_tokens_in,
        c.llm_tokens_out, c.cost_inr, c.source, c.created_at, c.updated_at, c.resolved_at,
        s.brand, s.reason_code, s.customer_name, s.customer_phone,
        s.address_line1, s.address_city, s.address_pincode, s.cod_amount,
        s.status AS shipment_status, s.courier_remark, s.payment_mode, s.payment_link, s.attempted_at,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
        (SELECT m.text FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message
      FROM conversations c
      JOIN shipments s ON c.awb = s.awb
      ${whereSql}
      ORDER BY c.updated_at DESC
      LIMIT ?
    `).all(...params, limit) as any[];
  }

  addMessage(msg: MessageRecord): number {
    const res = this.db.prepare(`
      INSERT INTO messages (conversation_id, sender, text, masked_text, intent, safety_blocked, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(msg.conversation_id, msg.sender, msg.text, msg.masked_text, msg.intent, msg.safety_blocked, msg.created_at);
    return Number(res.lastInsertRowid);
  }

  getMessages(conversationId: string): MessageRecord[] {
    return this.db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC').all(conversationId) as MessageRecord[];
  }

  addTimelineEvent(ev: TimelineEvent) {
    this.db.prepare(`
      INSERT INTO timeline (awb, conversation_id, event_type, detail, actor, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(ev.awb, ev.conversation_id, ev.event_type, ev.detail, ev.actor, ev.metadata_json, ev.created_at);
  }

  getTimeline(awb: string): TimelineEvent[] {
    return this.db.prepare('SELECT * FROM timeline WHERE awb = ? ORDER BY id ASC').all(awb) as TimelineEvent[];
  }

  getIdempotency(key: string): IdempotencyEntry | undefined {
    return this.db.prepare('SELECT * FROM idempotency_log WHERE idempotency_key = ?').get(key) as IdempotencyEntry | undefined;
  }

  upsertIdempotency(entry: IdempotencyEntry) {
    this.db.prepare(`
      INSERT INTO idempotency_log (idempotency_key, awb, action, payload_json, status, response_json, attempts, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(idempotency_key) DO UPDATE SET
        status = excluded.status,
        response_json = COALESCE(excluded.response_json, idempotency_log.response_json),
        attempts = excluded.attempts,
        updated_at = excluded.updated_at
    `).run(
      entry.idempotency_key, entry.awb, entry.action, entry.payload_json,
      entry.status, entry.response_json, entry.attempts, entry.created_at, entry.updated_at
    );
  }

  getIdempotencyLogsForAwb(awb: string): IdempotencyEntry[] {
    return this.db.prepare('SELECT * FROM idempotency_log WHERE awb = ? ORDER BY created_at DESC').all(awb) as IdempotencyEntry[];
  }

  getBrandConfig(brand: string): BrandConfig {
    const row = this.db.prepare('SELECT config_json FROM brand_configs WHERE brand = ?').get(brand) as { config_json: string } | undefined;
    if (row) return JSON.parse(row.config_json) as BrandConfig;
    return { ...DEFAULT_BRAND_CONFIG, brand };
  }

  listBrandConfigs(): BrandConfig[] {
    const rows = this.db.prepare('SELECT config_json FROM brand_configs ORDER BY brand ASC').all() as Array<{ config_json: string }>;
    return rows.map((r) => JSON.parse(r.config_json) as BrandConfig);
  }

  saveBrandConfig(cfg: BrandConfig) {
    this.db.prepare(`
      INSERT INTO brand_configs (brand, config_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(brand) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at
    `).run(cfg.brand, JSON.stringify(cfg), new Date().toISOString());
  }

  addVoiceCall(vc: VoiceCallRecord) {
    this.db.prepare(`
      INSERT INTO voice_calls (id, conversation_id, awb, language, status, transcript, duration_sec, cost_inr, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(vc.id, vc.conversation_id, vc.awb, vc.language, vc.status, vc.transcript, vc.duration_sec, vc.cost_inr, vc.created_at);
  }

  getVoiceCallsForConversation(conversationId: string): VoiceCallRecord[] {
    return this.db.prepare('SELECT * FROM voice_calls WHERE conversation_id = ? ORDER BY created_at DESC').all(conversationId) as VoiceCallRecord[];
  }

  addLlmAudit(entry: LlmAuditEntry) {
    this.db.prepare(`
      INSERT INTO llm_audit_log (conversation_id, provider, model, masked_prompt, raw_response, tokens_in, tokens_out, cost_inr, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(entry.conversation_id, entry.provider, entry.model, entry.masked_prompt, entry.raw_response, entry.tokens_in, entry.tokens_out, entry.cost_inr, entry.created_at);
  }

  getRecentLlmAudits(limit = 30): LlmAuditEntry[] {
    return this.db.prepare('SELECT * FROM llm_audit_log ORDER BY id DESC LIMIT ?').all(limit) as LlmAuditEntry[];
  }

  getMetrics() {
    const all = this.db.prepare('SELECT status, outcome_action, cost_inr, created_at, resolved_at, opted_out, reminder_sent, voice_call_triggered, language FROM conversations').all() as Array<{
      status: string;
      outcome_action: string | null;
      cost_inr: number;
      created_at: string;
      resolved_at: string | null;
      opted_out: number;
      reminder_sent: number;
      voice_call_triggered: number;
      language: string;
    }>;

    const contacted = all.length;
    const rescuedStatuses = new Set(['resolved_reattempt', 'resolved_address', 'resolved_prepaid']);
    const resolvedStatuses = new Set(['resolved_reattempt', 'resolved_address', 'resolved_prepaid', 'resolved_rto', 'opted_out', 'closed_polite']);
    const rescued = all.filter((c) => rescuedStatuses.has(c.status)).length;
    const resolved = all.filter((c) => resolvedStatuses.has(c.status)).length;
    const rtoConfirmed = all.filter((c) => c.status === 'resolved_rto').length;
    const optedOut = all.filter((c) => c.opted_out === 1 || c.status === 'opted_out').length;
    const handedToOps = all.filter((c) => c.status === 'handed_to_ops' || c.status === 'human_takeover').length;
    const totalCostInr = all.reduce((acc, c) => acc + (c.cost_inr || 0), 0);

    const resolveDurationsMin = all
      .filter((c) => c.resolved_at)
      .map((c) => Math.max(0.2, (new Date(c.resolved_at!).getTime() - new Date(c.created_at).getTime()) / 60000))
      .sort((a, b) => a - b);

    const medianResolveMin = resolveDurationsMin.length
      ? resolveDurationsMin[Math.floor(resolveDurationsMin.length / 2)]
      : 0;

    const byStatus: Record<string, number> = {};
    const byLang: Record<string, number> = {};
    for (const c of all) {
      byStatus[c.status] = (byStatus[c.status] || 0) + 1;
      byLang[c.language] = (byLang[c.language] || 0) + 1;
    }

    const totalIdempotency = (this.db.prepare('SELECT COUNT(*) as n FROM idempotency_log').get() as any)?.n || 0;
    const reconciledCount = (this.db.prepare("SELECT COUNT(*) as n FROM idempotency_log WHERE status = 'SUCCEEDED_RECONCILED'").get() as any)?.n || 0;
    const safetyBlockedCount = (this.db.prepare('SELECT COUNT(*) as n FROM messages WHERE safety_blocked = 1').get() as any)?.n || 0;
    const freightSavedInr = rescued * 175; // midpoint of ₹150–₹200 RTO cost

    return {
      contacted,
      resolved,
      rescued,
      rtoConfirmed,
      optedOut,
      handedToOps,
      rescuedPct: contacted ? Number(((rescued / contacted) * 100).toFixed(1)) : 0,
      resolvedPct: contacted ? Number(((resolved / contacted) * 100).toFixed(1)) : 0,
      medianTimeToResolveMin: Number(medianResolveMin.toFixed(1)),
      totalCostInr: Number(totalCostInr.toFixed(2)),
      costPerRescuedInr: rescued ? Number((totalCostInr / rescued).toFixed(2)) : 0,
      freightSavedInr,
      totalIdempotencyWrites: totalIdempotency,
      reconciledWrites: reconciledCount,
      safetyBlocks: safetyBlockedCount,
      byStatus,
      byLanguage: byLang,
    };
  }

  getConversationsDueForReminder(delaySec: number): ConversationRecord[] {
    const cutoff = new Date(Date.now() - delaySec * 1000).toISOString();
    return this.db.prepare(`
      SELECT * FROM conversations
      WHERE status = 'awaiting_reply'
        AND reminder_sent = 0
        AND human_takeover = 0
        AND opted_out = 0
        AND source = 'live'
        AND created_at <= ?
    `).all(cutoff) as ConversationRecord[];
  }

  getConversationsDueForOpsHandoff(delaySec: number): ConversationRecord[] {
    const cutoff = new Date(Date.now() - delaySec * 1000).toISOString();
    return this.db.prepare(`
      SELECT * FROM conversations
      WHERE status = 'reminded'
        AND reminder_sent = 1
        AND human_takeover = 0
        AND opted_out = 0
        AND source = 'live'
        AND reminder_sent_at <= ?
    `).all(cutoff) as ConversationRecord[];
  }

  close() {
    this.db.close();
  }
}

let _defaultDb: AppDatabase | null = null;
export function getDb(): AppDatabase {
  if (!_defaultDb) _defaultDb = new AppDatabase();
  return _defaultDb;
}
export { AppDatabase };
