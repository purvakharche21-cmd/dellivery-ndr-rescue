import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '../server/db.js';
import { TmsClient, buildIdempotencyKey, parseRetryAfterMs } from '../server/tmsClient.js';
import { AgentOrchestrator } from '../server/agent.js';
import { NdrPoller } from '../server/poller.js';

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

test('Tenant isolation: same AWB across two tenants produces distinct Idempotency-Keys and never leaks cache', async () => {
  const db = new AppDatabase(':memory:');
  const k1 = buildIdempotencyKey('SAME_AWB', 'reattempt', { date: '2026-12-26', slot: 'morning' }, 'tenant_A');
  const k2 = buildIdempotencyKey('SAME_AWB', 'reattempt', { date: '2026-12-26', slot: 'morning' }, 'tenant_B');
  assert.notEqual(k1, k2);

  let hits = 0;
  const mockFetch: typeof fetch = async () => {
    hits++;
    return jsonRes({
      awb: 'SAME_AWB', status: 'REATTEMPT_SCHEDULED', payment_mode: 'COD', opted_out: false,
      address: { line1: '1 St', city: 'Mumbai', pincode: '400001' },
      next_attempt: { date: '2026-12-26', slot: 'morning' },
    });
  };
  const clientA = new TmsClient({ apiKey: 'tms_tenant_key_AAA', db, baseUrl: 'http://mock', useSharedLimiter: false, fetchImpl: mockFetch });
  const clientB = new TmsClient({ apiKey: 'tms_tenant_key_BBB', db, baseUrl: 'http://mock', useSharedLimiter: false, fetchImpl: mockFetch });

  const rA = await clientA.scheduleReattempt('SAME_AWB', '2026-12-26', 'morning', 'n');
  const rB = await clientB.scheduleReattempt('SAME_AWB', '2026-12-26', 'morning', 'n');
  assert.equal(hits, 2); // Tenant B MUST NOT receive Tenant A's cached response!
  assert.equal(rA.deduped, false);
  assert.equal(rB.deduped, false);
  db.close();
});

test('parseRetryAfterMs handles >5s numeric seconds and HTTP-date without truncation', () => {
  assert.equal(parseRetryAfterMs('12'), 12_000);
  assert.equal(parseRetryAfterMs('30'), 30_000);
  const future = new Date(Date.now() + 9000).toUTCString();
  const parsed = parseRetryAfterMs(future)!;
  assert.ok(parsed >= 7000 && parsed <= 10500, `expected ~9000ms, got ${parsed}`);
});

test('Per-shipment mutex prevents concurrent duplicate writes', async () => {
  const db = new AppDatabase(':memory:');
  let postCount = 0;
  const mockFetch: typeof fetch = async () => {
    postCount++;
    await new Promise((r) => setTimeout(r, 40));
    return jsonRes({
      awb: 'CONC_AWB', status: 'REATTEMPT_SCHEDULED', payment_mode: 'COD', opted_out: false,
      address: { line1: '1 St', city: 'Mumbai', pincode: '400001' },
      next_attempt: { date: '2026-12-26', slot: 'evening' },
    });
  };
  const client = new TmsClient({ apiKey: 'tms_conc_key', db, baseUrl: 'http://mock', useSharedLimiter: false, fetchImpl: mockFetch });
  const [r1, r2, r3] = await Promise.all([
    client.scheduleReattempt('CONC_AWB', '2026-12-26', 'evening', 'n'),
    client.scheduleReattempt('CONC_AWB', '2026-12-26', 'evening', 'n'),
    client.scheduleReattempt('CONC_AWB', '2026-12-26', 'evening', 'n'),
  ]);
  assert.equal(postCount, 1);
  assert.equal([r1, r2, r3].filter((r) => r.deduped).length, 2);
  db.close();
});

test('NdrPoller processes all pages, resumes after error, handles new NDR on same AWB, and deduplicates repeat ndr_id', async () => {
  const db = new AppDatabase(':memory:');
  const orch = new AgentOrchestrator({ db });
  const poller = new NdrPoller(db, orch);

  let failPage2Once = true;
  const makeNdr = (ndr_id: string, awb: string) => ({
    ndr_id, awb, brand: 'Wakefit', reason_code: 'CUSTOMER_NOT_REACHABLE', courier_remark: 'Switched off',
    attempt_no: 1, attempted_at: new Date().toISOString(), payment_mode: 'COD', cod_amount: 399,
    customer: { name: 'U', phone: '9000000001', preferred_language: 'en' },
    address: { line1: '1 St', city: 'Mumbai', pincode: '400001' }, items: [],
  });

  const mockFetch: typeof fetch = async (url) => {
    const page = Number(new URL(String(url)).searchParams.get('page'));
    if (page === 1) {
      return jsonRes({ data: [makeNdr('N1', 'AWB_X'), makeNdr('N2', 'AWB_Y')], page: 1, per_page: 2, total: 3, next_page: 2 });
    }
    if (page === 2 && failPage2Once) {
      failPage2Once = false;
      return jsonRes({ error: 'temp fail' }, 500);
    }
    // Same AWB_X gets a brand new legitimate NDR_3!
    return jsonRes({ data: [makeNdr('N3', 'AWB_X'), makeNdr('N1', 'AWB_X')], page: 2, per_page: 2, total: 4, next_page: null });
  };
  const tms = new TmsClient({ apiKey: 'tms_poll_key', db, baseUrl: 'http://mock', maxRetries: 1, useSharedLimiter: false, fetchImpl: mockFetch });

  const c1 = await poller.runCycle({ apiKey: 'tms_poll_key', tmsClient: tms, perPage: 2 });
  assert.ok(c1.error);
  assert.equal(c1.newConversations, 2);
  assert.equal(c1.lastPage, 2); // Saved cursor at page 2!

  const c2 = await poller.runCycle({ apiKey: 'tms_poll_key', tmsClient: tms, perPage: 2 });
  assert.equal(c2.error, undefined);
  assert.equal(c2.newConversations, 1); // N3 (new NDR for AWB_X) created!
  assert.equal(c2.dedupedEvents, 1);    // N1 repeat deduped!
  db.close();
});

test('SQLite persistence survives server restart for idempotency log and single-reminder claim', async () => {
  const tmpFile = path.join(os.tmpdir(), `dlv_restart_${Date.now()}.db`);
  try {
    const db1 = new AppDatabase(tmpFile);
    const orch1 = new AgentOrchestrator({ db: db1 });
    const started = await orch1.startConversation({
      awb: 'AWB_RST', source: 'live',
      fallbackNdr: {
        ndr_id: 'NDR_RST', awb: 'AWB_RST', brand: 'Wakefit', reason_code: 'CUSTOMER_NOT_REACHABLE',
        courier_remark: '', attempt_no: 1, attempted_at: new Date().toISOString(), payment_mode: 'COD', cod_amount: 299,
        customer: { name: 'R', phone: '9111111111', preferred_language: 'en' },
        address: { line1: '1 St', city: 'Delhi', pincode: '110016' }, items: [],
      },
    });
    assert.equal(orch1.sendReminder(started.conversationId).sent, true);
    db1.upsertIdempotency({
      idempotency_key: 'dlv_test_persist_1', tenant_id: 'demo', awb: 'AWB_RST', action: 'reattempt',
      payload_json: '{}', status: 'SUCCEEDED', response_json: '{"status":"REATTEMPT_SCHEDULED"}',
      attempts: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    });
    db1.close();

    // Simulate process restart reopening the same SQLite DB
    const db2 = new AppDatabase(tmpFile);
    const orch2 = new AgentOrchestrator({ db: db2 });
    assert.equal(orch2.sendReminder(started.conversationId).sent, false); // NEVER sends 2nd reminder after restart!
    assert.equal(db2.getIdempotency('dlv_test_persist_1')?.status, 'SUCCEEDED');
    db2.close();
  } finally {
    for (const ext of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(tmpFile + ext); } catch {}
    }
  }
});
