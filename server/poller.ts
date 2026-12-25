import { AppDatabase } from './db.js';
import { AgentOrchestrator } from './agent.js';
import { TmsClient, TmsNdrEvent } from './tmsClient.js';

export interface PollCycleResult {
  pagesFetched: number;
  eventsSeen: number;
  newConversations: number;
  dedupedEvents: number;
  suppressedOptOuts: number;
  skippedOverlap: boolean;
  lastPage: number;
  error?: string;
}

/**
 * M2 Resumable, Overlap-Safe, Paginated Background NDR Poller.
 * - Uses poller_state in SQLite to resume cleanly after transient failures/restarts.
 * - Prevents overlapping cycles per tenant.
 * - Deduplicates strictly on (tenant_id, ndr_id) so legitimate NEW NDRs for an existing AWB are processed!
 * - Honors permanent phone-level STOP opt-out before starting any outreach.
 */
export class NdrPoller {
  private runningTenants = new Set<string>();

  constructor(
    private readonly db: AppDatabase,
    private readonly orchestrator: AgentOrchestrator
  ) {}

  async runCycle(opts: {
    apiKey: string;
    baseUrl?: string;
    perPage?: number;
    maxPages?: number;
    tmsClient?: TmsClient;
  }): Promise<PollCycleResult> {
    const tms = opts.tmsClient || new TmsClient({ apiKey: opts.apiKey, baseUrl: opts.baseUrl, db: this.db });
    const tenantId = tms.tenantId;

    if (this.runningTenants.has(tenantId)) {
      return {
        pagesFetched: 0,
        eventsSeen: 0,
        newConversations: 0,
        dedupedEvents: 0,
        suppressedOptOuts: 0,
        skippedOverlap: true,
        lastPage: this.db.getPollerState(tenantId)?.last_page || 1,
      };
    }

    this.runningTenants.add(tenantId);
    const prevState = this.db.getPollerState(tenantId);
    let currentPage = prevState?.last_status === 'partial_error' ? Math.max(1, prevState.last_page) : 1;
    let totalIngested = prevState?.total_ingested || 0;
    let pagesFetched = 0;
    let eventsSeen = 0;
    let newConversations = 0;
    let dedupedEvents = 0;
    let suppressedOptOuts = 0;

    try {
      await tms.fetchAllNdrs({
        status: 'open',
        perPage: opts.perPage ?? 50,
        startPage: currentPage,
        maxPages: opts.maxPages ?? 50,
        onPage: async (pageRes) => {
          pagesFetched++;
          for (const ndr of pageRes.data || []) {
            eventsSeen++;
            const outcome = await this.ingestOne(tenantId, ndr, opts.apiKey);
            if (outcome === 'deduped') dedupedEvents++;
            else if (outcome === 'suppressed_opt_out') suppressedOptOuts++;
            else if (outcome === 'started') {
              newConversations++;
              totalIngested++;
            }
          }
          currentPage = pageRes.next_page ?? 1;
          this.db.savePollerState({
            tenant_id: tenantId,
            last_page: currentPage,
            last_status: pageRes.next_page ? 'in_progress' : 'completed',
            total_ingested: totalIngested,
            last_error: null,
            updated_at: new Date().toISOString(),
          });
        },
      });

      this.db.savePollerState({
        tenant_id: tenantId,
        last_page: 1,
        last_status: 'completed',
        total_ingested: totalIngested,
        last_error: null,
        updated_at: new Date().toISOString(),
      });

      return {
        pagesFetched,
        eventsSeen,
        newConversations,
        dedupedEvents,
        suppressedOptOuts,
        skippedOverlap: false,
        lastPage: currentPage,
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      this.db.savePollerState({
        tenant_id: tenantId,
        last_page: currentPage,
        last_status: 'partial_error',
        total_ingested: totalIngested,
        last_error: msg,
        updated_at: new Date().toISOString(),
      });
      return {
        pagesFetched,
        eventsSeen,
        newConversations,
        dedupedEvents,
        suppressedOptOuts,
        skippedOverlap: false,
        lastPage: currentPage,
        error: msg,
      };
    } finally {
      this.runningTenants.delete(tenantId);
    }
  }

  async ingestOne(
    tenantId: string,
    ndr: TmsNdrEvent,
    apiKey: string | null
  ): Promise<'started' | 'deduped' | 'suppressed_opt_out'> {
    const ndrId = ndr.ndr_id || `NDR_${ndr.awb}`;
    const existingNdr = this.db.getNdrEvent(tenantId, ndrId);
    if (existingNdr?.conversation_id) {
      return 'deduped';
    }

    // Reserve ndr_id atomically
    this.db.recordNdrEvent(tenantId, ndrId, ndr.awb, null, ndr.reason_code);

    const started = await this.orchestrator.startConversation({
      awb: ndr.awb,
      tmsApiKey: apiKey,
      source: 'live',
      fallbackNdr: ndr,
    });
    this.db.linkNdrConversation(tenantId, ndrId, started.conversationId);

    const conv = this.db.getConversation(started.conversationId);
    if (conv?.opted_out) return 'suppressed_opt_out';
    return 'started';
  }
}
