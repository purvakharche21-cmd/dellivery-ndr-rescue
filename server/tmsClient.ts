import crypto from 'node:crypto';
import { AppDatabase } from './db.js';
import { config } from './config.js';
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

/**
 * Per-API-key sliding window rate limiter (default 28 req / 60s to stay safely under TMS 30 req/min limit).
 */
class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  constructor(private readonly maxRequests = 28, private readonly windowMs = 60_000) {}

  async acquire(key: string): Promise<void> {
    while (true) {
      const now = Date.now();
      const history = (this.buckets.get(key) || []).filter((ts) => now - ts < this.windowMs);
      if (history.length < this.maxRequests) {
        history.push(now);
        this.buckets.set(key, history);
        return;
      }
      const waitMs = Math.max(50, this.windowMs - (now - history[0]) + 25);
      await sleep(Math.min(waitMs, 5000));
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

export function buildIdempotencyKey(awb: string, action: string, payload: unknown): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${awb}|${action}|${canonicalJson(payload)}`)
    .digest('hex')
    .slice(0, 28);
  return `dlv_${action}_${hash}`;
}

export interface TmsClientOptions {
  baseUrl?: string;
  apiKey: string;
  db: AppDatabase;
  maxRetries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  useSharedLimiter?: boolean;
  fetchImpl?: typeof fetch;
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
 * - Rate limiting (sliding window <= 28 req/min/key + Retry-After honoring)
 * - Exponential backoff + jitter on 5xx, 429, network resets, and timeouts
 * - Pagination generator across /v1/ndr
 * - Persistent Idempotency-Key + read-after-write reconciliation for dropped write responses
 */
export class TmsClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly db: AppDatabase;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly timeoutMs: number;
  private readonly useSharedLimiter: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: TmsClientOptions) {
    this.baseUrl = (opts.baseUrl || config.tmsBaseUrl).replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.db = opts.db;
    this.maxRetries = opts.maxRetries ?? 5;
    this.baseDelayMs = opts.baseDelayMs ?? 250;
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.useSharedLimiter = opts.useSharedLimiter ?? true;
    this.fetchImpl = opts.fetchImpl || globalThis.fetch;
  }

  private async request<T>(
    method: 'GET' | 'POST',
    endpoint: string,
    opts?: {
      body?: unknown;
      idempotencyKey?: string;
    }
  ): Promise<{ data: T; attempts: number }> {
    const url = `${this.baseUrl}${endpoint}`;
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      if (this.useSharedLimiter) {
        await sharedLimiter.acquire(this.apiKey);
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
          lastError = new TmsHttpError(429, errText);
          if (attempt < this.maxRetries) {
            await sleep(Math.min(retryMs, 5000));
            continue;
          }
          throw lastError;
        }

        if (res.status >= 500) {
          lastError = new TmsHttpError(res.status, errText);
          if (attempt < this.maxRetries) {
            await sleep(this.computeBackoffMs(attempt));
            continue;
          }
          throw lastError;
        }

        // Non-retryable 4xx (e.g. 422 BAD_PINCODE, 404 NOT_FOUND)
        throw new TmsHttpError(res.status, errText);
      } catch (err: any) {
        clearTimeout(timer);
        if (err instanceof TmsHttpError && err.status < 500 && err.status !== 429) {
          throw err;
        }
        lastError = err;
        if (attempt < this.maxRetries) {
          await sleep(this.computeBackoffMs(attempt));
          continue;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('TMS request failed after retries');
  }

  private computeBackoffMs(attempt: number): number {
    const exp = this.baseDelayMs * Math.pow(2, attempt - 1);
    const jitter = Math.floor(Math.random() * 120);
    return Math.min(exp + jitter, 2500);
  }

  async getNdrByAwb(awb: string): Promise<TmsNdrEvent | null> {
    const { data } = await this.request<TmsNdrPage>('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    if (data?.data && data.data.length > 0) {
      return data.data[0];
    }
    return null;
  }

  async listNdrPage(params: { status?: 'open' | 'closed'; page?: number; perPage?: number } = {}): Promise<TmsNdrPage> {
    const status = params.status || 'open';
    const page = params.page || 1;
    const perPage = Math.min(50, params.perPage || 50);
    const { data } = await this.request<TmsNdrPage>(
      'GET',
      `/v1/ndr?status=${status}&page=${page}&per_page=${perPage}`
    );
    return data;
  }

  /**
   * Paginated fetcher across /v1/ndr until next_page is null or maxPages reached.
   */
  async fetchAllNdrs(opts: { status?: 'open' | 'closed'; perPage?: number; maxPages?: number } = {}): Promise<TmsNdrEvent[]> {
    const results: TmsNdrEvent[] = [];
    let page: number | null = 1;
    let pagesFetched = 0;
    const maxPages = opts.maxPages ?? 50;

    while (page !== null && pagesFetched < maxPages) {
      const res = await this.listNdrPage({ status: opts.status, page, perPage: opts.perPage });
      results.push(...(res.data || []));
      page = res.next_page ?? null;
      pagesFetched++;
    }
    return results;
  }

  async getShipment(awb: string): Promise<TmsShipment> {
    const { data } = await this.request<TmsShipment>('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
    return data;
  }

  async createSandboxNdr(payload: {
    reason_code: string;
    language: string;
    customer_name: string;
  }): Promise<TmsNdrEvent> {
    const { data } = await this.request<TmsNdrEvent>('POST', '/v1/sandbox/ndr', { body: payload });
    return data;
  }

  async registerWebhook(url: string): Promise<unknown> {
    const { data } = await this.request('POST', '/v1/webhooks', { body: { url } });
    return data;
  }

  async checkPincode(pincode: string): Promise<TmsPincodeResult> {
    const clean = pincode.trim();
    if (!/^[1-9]\d{5}$/.test(clean)) {
      return { pincode: clean, valid: false, serviceable: false };
    }

    const cached = pincodeCache.get(clean);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    try {
      const { data } = await this.request<TmsPincodeResult>('GET', `/v1/pincodes/${encodeURIComponent(clean)}`);
      const result: TmsPincodeResult = {
        pincode: clean,
        valid: Boolean(data.valid),
        serviceable: Boolean(data.serviceable),
      };
      pincodeCache.set(clean, { value: result, expiresAt: Date.now() + 10 * 60 * 1000 });
      return result;
    } catch (err) {
      // On repeated 5xx from flaky pincode lookup (e.g. unknown test pincode 999999),
      // fail closed for unserviceable rather than silently accepting bad pincodes.
      if (err instanceof TmsHttpError && (err.status === 404 || err.status === 422)) {
        return { pincode: clean, valid: false, serviceable: false };
      }
      throw err;
    }
  }

  /**
   * Core idempotent write-back helper:
   * 1. Checks local idempotency_log — returns cached response if already succeeded.
   * 2. Persists PENDING entry before sending HTTP request.
   * 3. Retries with the EXACT SAME Idempotency-Key on 5xx / 429 / dropped responses.
   * 4. If ambiguous failure persists (e.g. proxy dropped response after write succeeded),
   *    reconciles by reading GET /v1/shipments/{awb} and verifying desired state!
   */
  private async writeIdempotent(
    awb: string,
    action: string,
    endpoint: string,
    payload: Record<string, unknown>,
    verifyState: (shipment: TmsShipment) => boolean
  ): Promise<{ shipment: TmsShipment; idempotencyKey: string; deduped: boolean; reconciled: boolean }> {
    const idempotencyKey = buildIdempotencyKey(awb, action, payload);
    const existing = this.db.getIdempotency(idempotencyKey);
    if (existing && (existing.status === 'SUCCEEDED' || existing.status === 'SUCCEEDED_RECONCILED') && existing.response_json) {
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
      awb,
      action,
      payload_json: JSON.stringify(payload),
      status: 'PENDING',
      response_json: null,
      attempts: (existing?.attempts || 0) + 1,
      created_at: existing?.created_at || now,
      updated_at: now,
    });

    try {
      const { data, attempts } = await this.request<TmsShipment>('POST', endpoint, {
        body: payload,
        idempotencyKey,
      });
      this.db.upsertIdempotency({
        idempotency_key: idempotencyKey,
        awb,
        action,
        payload_json: JSON.stringify(payload),
        status: 'SUCCEEDED',
        response_json: JSON.stringify(data),
        attempts: (existing?.attempts || 0) + attempts,
        created_at: existing?.created_at || now,
        updated_at: new Date().toISOString(),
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
              awb,
              action,
              payload_json: JSON.stringify(payload),
              status: 'SUCCEEDED_RECONCILED',
              response_json: JSON.stringify(current),
              attempts: (existing?.attempts || 0) + this.maxRetries,
              created_at: existing?.created_at || now,
              updated_at: new Date().toISOString(),
            });
            return { shipment: current, idempotencyKey, deduped: false, reconciled: true };
          }
        } catch {
          // Fall through and record FAILED
        }
      }

      this.db.upsertIdempotency({
        idempotency_key: idempotencyKey,
        awb,
        action,
        payload_json: JSON.stringify(payload),
        status: 'FAILED',
        response_json: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
        attempts: (existing?.attempts || 0) + this.maxRetries,
        created_at: existing?.created_at || now,
        updated_at: new Date().toISOString(),
      });
      throw err;
    }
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

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (!Number.isNaN(seconds) && seconds >= 0) return seconds * 1000;
  const dateMs = Date.parse(header);
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

export function clearPincodeCache() {
  pincodeCache.clear();
}
