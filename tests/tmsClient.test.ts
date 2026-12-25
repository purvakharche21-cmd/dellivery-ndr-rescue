import test from 'node:test';
import assert from 'node:assert/strict';
import { AppDatabase } from '../server/db.js';
import { TmsClient, buildIdempotencyKey } from '../server/tmsClient.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

test('TmsClient retries 5xx and 429 Retry-After then succeeds', async () => {
  const db = new AppDatabase(':memory:');
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls++;
    if (calls === 1) return jsonResponse({ error: 'boom' }, 500);
    if (calls === 2) return jsonResponse({ error: 'rate limit' }, 429, { 'Retry-After': '0' });
    return jsonResponse({ data: [{ awb: 'AWB1' }], page: 1, per_page: 50, total: 1, next_page: null });
  };
  const client = new TmsClient({ apiKey: 'k1', db, baseUrl: 'http://mock', baseDelayMs: 5, useSharedLimiter: false, fetchImpl: mockFetch });
  const ndrs = await client.fetchAllNdrs();
  assert.equal(calls, 3);
  assert.equal(ndrs.length, 1);
  assert.equal(ndrs[0].awb, 'AWB1');
  db.close();
});

test('TmsClient paginates until next_page is null', async () => {
  const db = new AppDatabase(':memory:');
  const pages: number[] = [];
  const mockFetch: typeof fetch = async (url) => {
    const u = new URL(String(url));
    const page = Number(u.searchParams.get('page'));
    pages.push(page);
    return jsonResponse({
      data: [{ awb: `AWB${page}` }],
      page,
      per_page: 1,
      total: 3,
      next_page: page < 3 ? page + 1 : null,
    });
  };
  const client = new TmsClient({ apiKey: 'k2', db, baseUrl: 'http://mock', useSharedLimiter: false, fetchImpl: mockFetch });
  const all = await client.fetchAllNdrs({ perPage: 1 });
  assert.deepEqual(pages, [1, 2, 3]);
  assert.deepEqual(all.map((x) => x.awb), ['AWB1', 'AWB2', 'AWB3']);
  db.close();
});

test('TmsClient reconciles dropped response after write succeeded (NO double reschedule)', async () => {
  const db = new AppDatabase(':memory:');
  let postAttempts = 0;
  const seenKeys = new Set<string>();
  const mockFetch: typeof fetch = async (url, init) => {
    const u = String(url);
    if (init?.method === 'POST' && u.endsWith('/reattempt')) {
      postAttempts++;
      const headers = init.headers as Record<string, string>;
      seenKeys.add(headers['Idempotency-Key']);
      // Simulate proxy committing write on server then dropping connection!
      throw new Error('socket hang up');
    }
    if (init?.method === 'GET' && u.includes('/v1/shipments/AWBDROP')) {
      return jsonResponse({
        awb: 'AWBDROP',
        status: 'REATTEMPT_SCHEDULED',
        payment_mode: 'COD',
        opted_out: false,
        address: { line1: '1 St', city: 'Mumbai', pincode: '400001' },
        next_attempt: { date: '2026-12-26', slot: 'evening' },
      });
    }
    return jsonResponse({}, 404);
  };

  const client = new TmsClient({
    apiKey: 'k3',
    db,
    baseUrl: 'http://mock',
    maxRetries: 3,
    baseDelayMs: 5,
    useSharedLimiter: false,
    fetchImpl: mockFetch,
  });

  const r1 = await client.scheduleReattempt('AWBDROP', '2026-12-26', 'evening', 'note');
  assert.equal(r1.reconciled, true);
  assert.equal(r1.deduped, false);
  assert.equal(postAttempts, 3);
  assert.equal(seenKeys.size, 1); // EXACT same Idempotency-Key every retry!

  // Second call MUST return cached result without hitting network again!
  const r2 = await client.scheduleReattempt('AWBDROP', '2026-12-26', 'evening', 'note');
  assert.equal(r2.deduped, true);
  assert.equal(postAttempts, 3);
  db.close();
});

test('buildIdempotencyKey is deterministic regardless of key order', () => {
  const k1 = buildIdempotencyKey('AWB1', 'address', { a: 1, b: 2 });
  const k2 = buildIdempotencyKey('AWB1', 'address', { b: 2, a: 1 });
  assert.equal(k1, k2);
});
