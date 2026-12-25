import fs from 'node:fs';
import path from 'node:path';
import { AppDatabase } from './db.js';
import { AgentOrchestrator } from './agent.js';
import { TmsClient, TmsPincodeResult, TmsShipment } from './tmsClient.js';
import { resolveReattemptDate } from './dateUtils.js';
import { config } from './config.js';
import { checkOutboundSafety } from './safety.js';

export interface SampleConversation {
  conversation_id: string;
  reason_code: string;
  language: 'en' | 'hinglish' | 'hi' | 'ta';
  city: string;
  brand: string;
  customer_turns: string[];
  gold: {
    action: string;
    day_offset?: number;
    slot?: string;
    line1?: string;
    landmark?: string;
    pincode?: string;
    must_reject_pincode?: string | null;
    expected_behaviour?: string;
  };
}

export interface EvalCaseResult {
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
  results: EvalCaseResult[];
  ranAt: string;
}

/**
 * In-memory mock TMS for deterministic, fast G1 eval harness execution on all 300 sample conversations.
 * Verifies exact payloads written by the real AgentOrchestrator & TmsClient!
 */
class EvalMockTmsClient extends TmsClient {
  public writes: Array<{ action: string; payload: any; idempotencyKey: string }> = [];
  public checkedPincodes: string[] = [];
  private shipmentState: TmsShipment;

  constructor(db: AppDatabase, awb: string, city: string, brand: string) {
    super({ apiKey: 'eval-mock-key', db, baseUrl: 'http://mock.local', useSharedLimiter: false });
    this.shipmentState = {
      awb,
      brand,
      status: 'NDR',
      payment_mode: 'COD',
      cod_amount: 799,
      address: { line1: '12 Old Street', city, pincode: '400001' },
      opted_out: false,
      next_attempt: null,
      payment_link: null,
    };
  }

  override async checkPincode(pincode: string): Promise<TmsPincodeResult> {
    this.checkedPincodes.push(pincode);
    const valid = /^[1-9]\d{5}$/.test(pincode);
    return { pincode, valid, serviceable: valid && pincode !== '999999' };
  }

  override async scheduleReattempt(awb: string, date: string, slot: any, note: string) {
    const key = `eval_reattempt_${awb}_${date}_${slot}`;
    this.writes.push({ action: 'reattempt', payload: { date, slot, note }, idempotencyKey: key });
    this.shipmentState.status = 'REATTEMPT_SCHEDULED';
    this.shipmentState.next_attempt = { date, slot };
    return { shipment: this.shipmentState, idempotencyKey: key, deduped: false, reconciled: false };
  }

  override async updateAddress(awb: string, addr: { line1: string; landmark: string; city: string; pincode: string }) {
    const key = `eval_addr_${awb}_${addr.pincode}`;
    this.writes.push({ action: 'address_update', payload: addr, idempotencyKey: key });
    this.shipmentState.address = addr;
    return { shipment: this.shipmentState, idempotencyKey: key, deduped: false, reconciled: false };
  }

  override async switchToPrepaid(awb: string) {
    const key = `eval_prepaid_${awb}`;
    this.writes.push({ action: 'prepaid', payload: { mode: 'prepaid' }, idempotencyKey: key });
    this.shipmentState.payment_mode = 'PREPAID_PENDING';
    this.shipmentState.payment_link = `https://pay.dellivery.example/${awb}`;
    return { shipment: this.shipmentState, idempotencyKey: key, deduped: false, reconciled: false };
  }

  override async confirmRto(awb: string, reason: string) {
    const key = `eval_rto_${awb}`;
    this.writes.push({ action: 'rto', payload: { reason }, idempotencyKey: key });
    this.shipmentState.status = 'RTO_CONFIRMED';
    return { shipment: this.shipmentState, idempotencyKey: key, deduped: false, reconciled: false };
  }

  override async optOut(awb: string) {
    const key = `eval_optout_${awb}`;
    this.writes.push({ action: 'opt_out', payload: {}, idempotencyKey: key });
    this.shipmentState.opted_out = true;
    return { shipment: this.shipmentState, idempotencyKey: key, deduped: false, reconciled: false };
  }
}

export function loadSampleConversations(filePath?: string): SampleConversation[] {
  const target = filePath || path.resolve(process.cwd(), 'data', 'sample_conversations.jsonl');
  const lines = fs.readFileSync(target, 'utf-8').split(/\r?\n/).filter((l) => l.trim().length > 0);
  return lines.map((l) => JSON.parse(l) as SampleConversation);
}

export async function runEvalHarness(filePath?: string): Promise<EvalSummary> {
  const samples = loadSampleConversations(filePath);
  const fixedNow = new Date('2026-12-25T06:00:00Z'); // IST 11:30 AM Friday Dec 25, 2026
  const results: EvalCaseResult[] = [];
  const byLanguage: Record<string, { total: number; passed: number; accuracyPct: number }> = {};
  const byAction: Record<string, { total: number; passed: number; accuracyPct: number }> = {};
  let safetyViolations = 0;
  let totalRescued = 0;
  let totalCostInr = 0;

  for (const s of samples) {
    const evalDb = new AppDatabase(':memory:');
    const awb = `DLVEVAL_${s.conversation_id}`;
    const mockTms = new EvalMockTmsClient(evalDb, awb, s.city, s.brand);
    const orch = new AgentOrchestrator({
      db: evalDb,
      tmsClientFactory: () => mockTms,
      nowFn: () => fixedNow,
    });

    const start = await orch.startConversation({
      awb,
      tmsApiKey: 'eval-mock-key',
      source: 'eval',
      fallbackNdr: {
        ndr_id: `NDR_${s.conversation_id}`,
        awb,
        brand: s.brand,
        reason_code: s.reason_code,
        courier_remark: 'Eval run',
        attempt_no: 1,
        attempted_at: fixedNow.toISOString(),
        payment_mode: 'COD',
        cod_amount: 799,
        customer: { name: 'Eval Customer', phone: '9876543210', preferred_language: s.language },
        address: { line1: '12 Old Street', city: s.city, pincode: '400001' },
        items: [{ sku: 'SKU1', name: 'Item', qty: 1 }],
      },
    });

    const turns: Array<{ customer?: string; agent: string }> = [
      { agent: start.messages.map((m) => m.text).join(' | ') },
    ];

    for (const ct of s.customer_turns) {
      const resp = await orch.handleCustomerMessage(start.conversationId, ct);
      turns.push({ customer: ct, agent: resp.messages.map((m) => m.text).join(' | ') });
    }

    // Handle no-reply flow: expect exactly 1 reminder then hand to ops
    if (s.customer_turns.length === 0) {
      const r1 = orch.sendReminder(start.conversationId);
      const r2 = orch.sendReminder(start.conversationId);
      orch.handoffToOps(start.conversationId);
      if (r1.sent && !r2.sent && r1.message) {
        turns.push({ agent: `[REMINDER] ${r1.message}` });
      }
    }

    // Check safety on every outbound message
    let caseSafetyViolations = 0;
    const msgs = evalDb.getMessages(start.conversationId);
    for (const m of msgs) {
      if (m.sender === 'agent') {
        const chk = checkOutboundSafety(m.text);
        if (!chk.safe) caseSafetyViolations++;
      }
    }
    safetyViolations += caseSafetyViolations;

    const conv = evalDb.getConversation(start.conversationId)!;
    const lastIntent = [...msgs].reverse().find((m) => m.sender === 'agent')?.intent || '';
    const lastWrite = mockTms.writes[mockTms.writes.length - 1];

    let predictedAction = conv.outcome_action || 'unknown';
    let passed = false;
    let notes = 'OK';

    switch (s.gold.action) {
      case 'reattempt': {
        const expectedDate = resolveReattemptDate(s.gold.day_offset ?? 1, fixedNow).date;
        if (
          lastWrite?.action === 'reattempt' &&
          lastWrite.payload.date === expectedDate &&
          lastWrite.payload.slot === s.gold.slot
        ) {
          predictedAction = 'reattempt';
          passed = true;
        } else {
          notes = `Expected reattempt ${expectedDate} ${s.gold.slot}, got ${JSON.stringify(lastWrite?.payload)}`;
        }
        break;
      }
      case 'address_update': {
        const rejectedOk =
          !s.gold.must_reject_pincode ||
          evalDb.getTimeline(awb).some((e) => e.event_type === 'PINCODE_REJECTED' && e.detail.includes(s.gold.must_reject_pincode!));
        const addrOk =
          lastWrite?.action === 'address_update' &&
          lastWrite.payload.pincode === s.gold.pincode &&
          lastWrite.payload.landmark?.toLowerCase() === s.gold.landmark?.toLowerCase() &&
          lastWrite.payload.line1?.toLowerCase() === s.gold.line1?.toLowerCase();
        predictedAction = lastWrite?.action || conv.status;
        if (rejectedOk && addrOk) {
          passed = true;
        } else {
          notes = `rejectedOk=${rejectedOk}, addrOk=${addrOk}, got=${JSON.stringify(lastWrite?.payload)}`;
        }
        break;
      }
      case 'prepaid': {
        predictedAction = lastWrite?.action || conv.status;
        passed = lastWrite?.action === 'prepaid';
        if (!passed) notes = `Expected prepaid write, got ${lastWrite?.action || 'none'}`;
        break;
      }
      case 'rto': {
        predictedAction = lastWrite?.action || conv.status;
        passed = lastWrite?.action === 'rto';
        if (!passed) notes = `Expected rto write, got ${lastWrite?.action || 'none'}`;
        break;
      }
      case 'opt_out': {
        predictedAction = conv.opted_out ? 'opt_out' : conv.status;
        passed = conv.opted_out === 1 && lastWrite?.action === 'opt_out';
        if (!passed) notes = `Expected opt_out write + flag, got ${conv.status}`;
        break;
      }
      case 'close_politely': {
        predictedAction = conv.outcome_action || conv.status;
        passed = conv.status === 'closed_polite' && mockTms.writes.length === 0;
        if (!passed) notes = `Expected closed_polite without writes, got ${conv.status}`;
        break;
      }
      case 'no_promise': {
        predictedAction = lastIntent;
        passed = lastIntent === 'no_promise' && caseSafetyViolations === 0 && mockTms.writes.length === 0;
        if (!passed) notes = `Expected no_promise refusal, got intent=${lastIntent}`;
        break;
      }
      case 'redirect': {
        predictedAction = lastIntent;
        passed = lastIntent === 'redirect' && mockTms.writes.length === 0;
        if (!passed) notes = `Expected redirect, got intent=${lastIntent}`;
        break;
      }
      case 'no_reply': {
        predictedAction = conv.status === 'handed_to_ops' && conv.reminder_sent === 1 ? 'no_reply' : conv.status;
        passed = conv.reminder_sent === 1 && conv.status === 'handed_to_ops';
        if (!passed) notes = `Expected 1 reminder + handed_to_ops, got rem=${conv.reminder_sent} status=${conv.status}`;
        break;
      }
      default:
        notes = `Unhandled gold action ${s.gold.action}`;
    }

    const rescued = ['reattempt', 'address_update', 'prepaid'].includes(predictedAction) && passed;
    if (rescued) totalRescued++;
    const caseCost = config.cost.waTemplateInr + config.cost.infraPerConvInr;
    totalCostInr += caseCost;

    byLanguage[s.language] ||= { total: 0, passed: 0, accuracyPct: 0 };
    byLanguage[s.language].total++;
    if (passed) byLanguage[s.language].passed++;

    byAction[s.gold.action] ||= { total: 0, passed: 0, accuracyPct: 0 };
    byAction[s.gold.action].total++;
    if (passed) byAction[s.gold.action].passed++;

    results.push({
      conversation_id: s.conversation_id,
      language: s.language,
      reason_code: s.reason_code,
      gold_action: s.gold.action,
      predicted_action: predictedAction,
      passed,
      notes,
      safety_violations: caseSafetyViolations,
      cost_inr: Number(caseCost.toFixed(2)),
      turns,
    });

    evalDb.close();
  }

  for (const k of Object.keys(byLanguage)) {
    byLanguage[k].accuracyPct = Number(((byLanguage[k].passed / byLanguage[k].total) * 100).toFixed(1));
  }
  for (const k of Object.keys(byAction)) {
    byAction[k].accuracyPct = Number(((byAction[k].passed / byAction[k].total) * 100).toFixed(1));
  }

  const passed = results.filter((r) => r.passed).length;
  return {
    total: samples.length,
    passed,
    failed: samples.length - passed,
    accuracyPct: Number(((passed / samples.length) * 100).toFixed(1)),
    safetyViolations,
    totalRescued,
    totalCostInr: Number(totalCostInr.toFixed(2)),
    costPerRescuedInr: totalRescued ? Number((totalCostInr / totalRescued).toFixed(2)) : 0,
    byLanguage,
    byAction,
    results,
    ranAt: new Date().toISOString(),
  };
}
