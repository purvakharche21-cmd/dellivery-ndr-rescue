import crypto from 'node:crypto';
import { AppDatabase } from './db.js';
import { config, tenantIdFromKey } from './config.js';
import { Slot } from './dateUtils.js';

export interface TmsNdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: string;
  cod_amount: number;
  customer: {
    name: string;
    phone: string;
    preferred_language: string | null;
  };
  address: {
    line1: string;
    landmark?: string;
    city: string;
    pincode: string;
  };
  items: Array<{ sku: string; name: string; qty: number }>;
  status?: string;
}

export interface TmsNdrPage {
  data: TmsNdrEvent[];
  page: number;
  per_page: number;
  total: number;
  next_page: number | null;
}

export interface TmsShipment {
  awb: string;
  brand?: string;
  status: string;
  payment_mode: string;
  payment_link?: string | null;
  cod_amount?: number;
  address: {
    line1: string;
    landmark?: string;
    city: string;
    pincode: string;
  };
  next_attempt?: { date: string; slot: string } | null;
  opted_out: boolean;
  timeline?: Array<{ at: string; event: string; detail: string }>;
}

export interface TmsPincodeResult {
  pincode: string;
  valid: boolean;
  serviceable: boolean;
}

export interface TmsTelemetryEvent {
  type:
    | 'TMS_RETRY'
    | 'TMS_RATE_LIMITED'
    | 'TMS_WRITE_ATTEMPT'
    | 'TMS_IDEMPOTENCY_DEDUPED'
    | 'TMS_RECONCILED'
    | 'TMS_WRITE_SUCCESS'
    | 'TMS_WRITE_FAILED';
  awb?: string;
  action?: string;
  detail: string;
  metadata?: Record<string, unknown>;
}

/**
 * Per-API-key sliding window rate limiter (default 28 req / 60s to stay safely under TMS 30 req/min limit).
 * NEVER prematurely bypasses the window!
 */
class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private queues = new Map<string, Promise<void>>();

  constructor(private readonly maxRequests = 28, private readonly windowMs = 60_000) {}

  async acquire(key: string): Promise<void> {
    const prev = this.queues.get(key) || Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => { release = resolve; });
    this.queues.set(key, prev.then(() => next));
    await prev;
    try {
      while (true) {
        const now = Date.now();
        const history = (this.buckets.get(key) || []).filter((ts) => now - ts < this.windowMs);
        if (history.length < this.maxRequests) {
          history.push(now);
          this.buckets.set(key, history);
          return;
        }
        const waitMs = Math.max(50, this.windowMs - (now - history[0]) + 30);
        await sleep(waitMs);
      }
    } finally {
      release();
    }
  }
}

/**
 * Per-(tenant, awb) async mutex to serialize concurrent writes and prevent contradictory updates.
 */
const shipmentLocks = new Map<string, Promise<void>>();
async function withShipmentLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = shipmentLocks.get(lockKey) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  shipmentLocks.set(lockKey, prev.then(() => gate));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (shipmentLocks.get(lockKey) === gate) {
      shipmentLocks.delete(lockKey);
    }
  }
}

const sharedLimiter = new SlidingWindowRateLimiter(28, 60_000);
const pincodeCache = new Map<string, { value: TmsPincodeResult; expiresAt: number }>();

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function canonicalJson(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(canonicalJson).join(',')}]`;
  const entries = Object.keys(obj as Record<string, unknown>)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((obj as Record<string, unknown>)[k])}`);
  return `{${entries.join(',')}}`;
}

/**
 * Tenant-isolated deterministic Idempotency-Key.
 * Two tenants sharing the same AWB string will NEVER collide or read each other's cached response!
 */
export function buildIdempotencyKey(awb: string, action: string, payload: unknown, tenantId = 'demo'): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${tenantId}|${awb}|${action}|${canonicalJson(payload)}`)
    .digest('hex')
    .slice(0, 28);
  return `dlv_${tenantId}_${action}_${hash}`;
}

export interface TmsClientOptions {
  baseUrl?: string;
  apiKey: string;
  db: AppDatabase;
  maxRetries?: number;
  baseDelayMs?: number;
  maxRetryAfterMs?: number;
  timeoutMs?: number;
  useSharedLimiter?: boolean;
  fetchImpl?: typeof fetch;
  onEvent?: (ev: TmsTelemetryEvent) => void;
}

export class TmsHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly bodyText: string,
    message?: string
  ) {
    super(message || `TMS HTTP ${status}: ${bodyText}`);
  }
}

/**
 * M2 Resilient TMS Client:
 * - Tenant-scoped rate limiting (sliding window <= 28 req/min/key, strict FIFO queue)
 * - Honors full Retry-After (both numeric seconds and HTTP-date, NO 5-second truncation!)
 * - Exponential backoff + jitter on 5xx, 429, network resets, and timeouts
 * - Never retries non-retryable 4xx validation errors (e.g. 422 BAD_PINCODE, 404)
 * - Paginated iterator across /v1/ndr with safe page-by-page callback for resuming
 * - Persistent tenant-isolated Idempotency-Key + per-shipment lock + read-after-write reconciliation
 */
export class TmsClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  public readonly tenantId: string;
  private readonly db: AppDatabase;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxRetryAfterMs: number;
  private readonly timeoutMs: number;
  private readonly useSharedLimiter: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly onEvent?: (ev: TmsTelemetryEvent) => void;

  constructor(opts: TmsClientOptions) {
    this.baseUrl = (opts.baseUrl || config.tmsBaseUrl).replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.tenantId = tenantIdFromKey(opts.apiKey);
    this.db = opts.db;
    this.maxRetries = opts.maxRetries ?? 5;
    this.baseDelayMs = opts.baseDelayMs ?? 250;
    // Allow valid Retry-After headers up to 120s without truncating to 5s!
    this.maxRetryAfterMs = opts.maxRetryAfterMs ?? 120_000;
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.useSharedLimiter = opts.useSharedLimiter ?? true;
    this.fetchImpl = opts.fetchImpl || globalThis.fetch;
    this.onEvent = opts.onEvent;
  }

  private emit(ev: TmsTelemetryEvent) {
    try {
      this.onEvent?.(ev);
    } catch {
      // Telemetry callbacks must never break TMS operations
    }
  }

  private async request<T>(
    method: 'GET' | 'POST',
    endpoint: string,
    opts?: {
      body?: unknown;
      idempotencyKey?: string;
      awb?: string;
      action?: string;
    }
  ): Promise<{ data: T; attempts: number }> {
    const url = `${this.baseUrl}${endpoint}`;
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      if (this.useSharedLimiter) {
        await sharedLimiter.acquire(this.tenantId);
      }

      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
      };
      if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
      if (opts?.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchImpl(url, {
          method,
          headers,
          body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (res.ok) {
          const text = await res.text();
          const data = (text ? JSON.parse(text) : {}) as T;
          return { data, attempts: attempt };
        }

        const errText = await res.text();
        if (res.status === 429) {
          const retryAfter = res.headers.get('retry-after');
          const retryMs = parseRetryAfterMs(retryAfter) ?? this.computeBackoffMs(attempt);
          const boundedWaitMs = Math.min(retryMs, this.maxRetryAfterMs);
          lastError = new TmsHttpError(429, errText);
          this.emit({
            type: 'TMS_RATE_LIMITED',
            awb: opts?.awb,
            action: opts?.action,
            detail: `HTTP 429 on attempt ${attempt}; honoring Retry-After (${boundedWaitMs}ms)`,
            metadata: { attempt, retryAfterHeader: retryAfter, waitMs: boundedWaitMs },
          });
          if (attempt < this.maxRetries) {
            await sleep(boundedWaitMs);
            continue;
          }
          throw lastError;
        }

        if (res.status >= 500) {
          const waitMs = this.computeBackoffMs(attempt);
          lastError = new TmsHttpError(res.status, errText);
          this.emit({
            type: 'TMS_RETRY',
            awb: opts?.awb,
            action: opts?.action,
            detail: `HTTP ${res.status} on attempt ${attempt}; retrying in ${waitMs}ms`,
            metadata: { attempt, status: res.status, waitMs },
          });
          if (attempt < this.maxRetries) {
            await sleep(waitMs);
            continue;
          }
          throw lastError;
        }

        // Non-retryable 4xx (e.g. 422 BAD_PINCODE, 404 NOT_FOUND, 401 UNAUTHORIZED)
        throw new TmsHttpError(res.status, errText);
      } catch (err: any) {
        clearTimeout(timer);
        if (err instanceof TmsHttpError && err.status < 500 && err.status !== 429) {
          throw err;
        }
        lastError = err;
        if (attempt < this.maxRetries) {
          const waitMs = this.computeBackoffMs(attempt);
          this.emit({
            type: 'TMS_RETRY',
            awb: opts?.awb,
            action: opts?.action,
            detail: `Network/timeout failure on attempt ${attempt}; retrying with same key in ${waitMs}ms`,
            metadata: { attempt, error: err?.message || 'network_error', waitMs },
          });
          await sleep(waitMs);
          continue;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('TMS request failed after retries');
  }

  private computeBackoffMs(attempt: number): number {
    const exp = this.baseDelayMs * Math.pow(2, attempt - 1);
    const jitter = Math.floor(Math.random() * 120);
    return Math.min(exp + jitter, 5000);
  }

  async getNdrByAwb(awb: string): Promise<TmsNdrEvent | null> {
    const { data } = await this.request<TmsNdrPage>('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`, { awb, action: 'get_ndr' });
    if (data?.data && data.data.length > 0) {
      // Return the newest open NDR if multiple exist for this AWB
      const open = data.data.filter((n) => n.status !== 'closed');
      return open.length > 0 ? open[open.length - 1] : data.data[data.data.length - 1];
    }
    return null;
  }

  async listNdrPage(params: { status?: 'open' | 'closed'; page?: number; perPage?: number } = {}): Promise<TmsNdrPage> {
    const status = params.status || 'open';
    const page = params.page || 1;
    const perPage = Math.min(50, params.perPage || 50);
    const { data } = await this.request<TmsNdrPage>(
      'GET',
      `/v1/ndr?status=${status}&page=${page}&per_page=${perPage}`,
      { action: 'list_ndr' }
    );
    return data;
  }

  /**
   * Paginated fetcher across /v1/ndr until next_page is null or maxPages reached.
   * Supports startPage + onPage callback so background polling resumes safely after failures!
   */
  async fetchAllNdrs(opts: {
    status?: 'open' | 'closed';
    perPage?: number;
    startPage?: number;
    maxPages?: number;
    onPage?: (page: TmsNdrPage) => Promise<void> | void;
  } = {}): Promise<TmsNdrEvent[]> {
    const results: TmsNdrEvent[] = [];
    let page: number | null = opts.startPage ?? 1;
    let pagesFetched = 0;
    const maxPages = opts.maxPages ?? 50;

    while (page !== null && pagesFetched < maxPages) {
      const res = await this.listNdrPage({ status: opts.status, page, perPage: opts.perPage });
      results.push(...(res.data || []));
      if (opts.onPage) await opts.onPage(res);
      page = res.next_page ?? null;
      pagesFetched++;
    }
    return results;
  }

  async getShipment(awb: string): Promise<TmsShipment> {
    const { data } = await this.request<TmsShipment>('GET', `/v1/shipments/${encodeURIComponent(awb)}`, { awb, action: 'get_shipment' });
    return data;
  }

  async createSandboxNdr(payload: {
    reason_code: string;
    language: string;
    customer_name: string;
  }): Promise<TmsNdrEvent> {
    const { data } = await this.request<TmsNdrEvent>('POST', '/v1/sandbox/ndr', { body: payload, action: 'create_sandbox_ndr' });
    return data;
  }

  async registerWebhook(url: string): Promise<unknown> {
    const { data } = await this.request('POST', '/v1/webhooks', { body: { url }, action: 'register_webhook' });
    return data;
  }

  async checkPincode(pincode: string): Promise<TmsPincodeResult> {
    const clean = pincode.trim();
    if (!/^[1-9]\d{5}$/.test(clean)) {
      return { pincode: clean, valid: false, serviceable: false };
    }

    const cacheKey = `${this.tenantId}:${clean}`;
    const cached = pincodeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    try {
      const { data } = await this.request<TmsPincodeResult>('GET', `/v1/pincodes/${encodeURIComponent(clean)}`, { action: 'check_pincode' });
      const result: TmsPincodeResult = {
        pincode: clean,
        valid: Boolean(data.valid),
        serviceable: Boolean(data.serviceable),
      };
      pincodeCache.set(cacheKey, { value: result, expiresAt: Date.now() + 10 * 60 * 1000 });
      return result;
    } catch (err) {
      if (err instanceof TmsHttpError && (err.status === 404 || err.status === 422)) {
        return { pincode: clean, valid: false, serviceable: false };
      }
      throw err;
    }
  }

  /**
   * Core tenant-isolated, mutex-locked, idempotent write-back helper:
   * 1. Acquires per-(tenant, awb) async mutex to eliminate concurrent duplicate/contradictory writes.
   * 2. Checks SQLite idempotency_log scoped by tenantId — returns cached response if already succeeded.
   * 3. Persists PENDING entry before sending HTTP request.
   * 4. Retries with the EXACT SAME Idempotency-Key on 5xx / 429 / dropped responses.
   * 5. On ambiguous failure (e.g. proxy dropped response after commit), reconciles via GET /v1/shipments/{awb}.
   */
  private async writeIdempotent(
    awb: string,
    action: string,
    endpoint: string,
    payload: Record<string, unknown>,
    verifyState: (shipment: TmsShipment) => boolean
  ): Promise<{ shipment: TmsShipment; idempotencyKey: string; deduped: boolean; reconciled: boolean }> {
    const lockKey = `${this.tenantId}:${awb}`;
    return withShipmentLock(lockKey, async () => {
      const idempotencyKey = buildIdempotencyKey(awb, action, payload, this.tenantId);
      const existing = this.db.getIdempotency(idempotencyKey);
      if (
        existing &&
        existing.tenant_id === this.tenantId &&
        (existing.status === 'SUCCEEDED' || existing.status === 'SUCCEEDED_RECONCILED') &&
        existing.response_json
      ) {
        this.emit({
          type: 'TMS_IDEMPOTENCY_DEDUPED',
          awb,
          action,
          detail: `Skipped duplicate write; reused cached result (${idempotencyKey})`,
          metadata: { idempotencyKey },
        });
        return {
          shipment: JSON.parse(existing.response_json) as TmsShipment,
          idempotencyKey,
          deduped: true,
          reconciled: existing.status === 'SUCCEEDED_RECONCILED',
        };
      }

      const now = new Date().toISOString();
      this.db.upsertIdempotency({
        idempotency_key: idempotencyKey,
        tenant_id: this.tenantId,
        awb,
        action,
        payload_json: JSON.stringify(payload),
        status: 'PENDING',
        response_json: null,
        attempts: (existing?.attempts || 0) + 1,
        created_at: existing?.created_at || now,
        updated_at: now,
      });

      this.emit({
        type: 'TMS_WRITE_ATTEMPT',
        awb,
        action,
        detail: `Sending ${action} write with Idempotency-Key ${idempotencyKey}`,
        metadata: { idempotencyKey },
      });

      try {
        const { data, attempts } = await this.request<TmsShipment>('POST', endpoint, {
          body: payload,
          idempotencyKey,
          awb,
          action,
        });
        this.db.upsertIdempotency({
          idempotency_key: idempotencyKey,
          tenant_id: this.tenantId,
          awb,
          action,
          payload_json: JSON.stringify(payload),
          status: 'SUCCEEDED',
          response_json: JSON.stringify(data),
          attempts: (existing?.attempts || 0) + attempts,
          created_at: existing?.created_at || now,
          updated_at: new Date().toISOString(),
        });
        this.emit({
          type: 'TMS_WRITE_SUCCESS',
          awb,
          action,
          detail: `${action} committed in TMS (${attempts} attempt(s), key ${idempotencyKey})`,
          metadata: { idempotencyKey, attempts },
        });
        return { shipment: data, idempotencyKey, deduped: false, reconciled: false };
      } catch (err) {
        // Read-after-write reconciliation for dropped responses / post-commit 5xx
        if (!(err instanceof TmsHttpError && err.status >= 400 && err.status < 500 && err.status !== 429)) {
          try {
            const current = await this.getShipment(awb);
            if (verifyState(current)) {
              this.db.upsertIdempotency({
                idempotency_key: idempotencyKey,
                tenant_id: this.tenantId,
                awb,
                action,
                payload_json: JSON.stringify(payload),
                status: 'SUCCEEDED_RECONCILED',
                response_json: JSON.stringify(current),
                attempts: (existing?.attempts || 0) + this.maxRetries,
                created_at: existing?.created_at || now,
                updated_at: new Date().toISOString(),
              });
              this.emit({
                type: 'TMS_RECONCILED',
                awb,
                action,
                detail: `Read-after-write reconciliation confirmed ${action} committed (${idempotencyKey})`,
                metadata: { idempotencyKey },
              });
              return { shipment: current, idempotencyKey, deduped: false, reconciled: true };
            }
          } catch {
            // Fall through and record FAILED for safe manual recovery
          }
        }

        const errMsg = err instanceof Error ? err.message : String(err);
        this.db.upsertIdempotency({
          idempotency_key: idempotencyKey,
          tenant_id: this.tenantId,
          awb,
          action,
          payload_json: JSON.stringify(payload),
          status: 'FAILED',
          response_json: JSON.stringify({ error: errMsg }),
          attempts: (existing?.attempts || 0) + this.maxRetries,
          created_at: existing?.created_at || now,
          updated_at: new Date().toISOString(),
        });
        this.emit({
          type: 'TMS_WRITE_FAILED',
          awb,
          action,
          detail: `${action} failed safely (${errMsg}) — preserved key ${idempotencyKey}`,
          metadata: { idempotencyKey, error: errMsg },
        });
        throw err;
      }
    });
  }

  async scheduleReattempt(awb: string, date: string, slot: Slot, note: string) {
    return this.writeIdempotent(
      awb,
      'reattempt',
      `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
      { date, slot, note },
      (s) =>
        s.status === 'REATTEMPT_SCHEDULED' &&
        s.next_attempt?.date === date &&
        s.next_attempt?.slot === slot
    );
  }

  async updateAddress(awb: string, addr: { line1: string; landmark: string; city: string; pincode: string }) {
    return this.writeIdempotent(
      awb,
      'address',
      `/v1/shipments/${encodeURIComponent(awb)}/address`,
      addr,
      (s) =>
        s.address?.pincode === addr.pincode &&
        s.address?.line1?.toLowerCase().includes(addr.line1.toLowerCase().slice(0, 12))
    );
  }

  async switchToPrepaid(awb: string) {
    return this.writeIdempotent(
      awb,
      'payment_mode',
      `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
      { mode: 'prepaid' },
      (s) => s.payment_mode === 'PREPAID_PENDING' || s.payment_mode === 'PREPAID'
    );
  }

  async confirmRto(awb: string, reason: string) {
    return this.writeIdempotent(
      awb,
      'rto',
      `/v1/shipments/${encodeURIComponent(awb)}/rto`,
      { reason },
      (s) => s.status === 'RTO_CONFIRMED'
    );
  }

  async optOut(awb: string) {
    return this.writeIdempotent(
      awb,
      'opt_out',
      `/v1/shipments/${encodeURIComponent(awb)}/opt-out`,
      {},
      (s) => Boolean(s.opted_out)
    );
  }
}

export function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  const seconds = Number(trimmed);
  if (!Number.isNaN(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

export function clearPincodeCache() {
  pincodeCache.clear();
}
