import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { AppDatabase } from '../server/db.js';
import { AgentOrchestrator } from '../server/agent.js';
import { createEvalRouter } from '../server/routes/eval.js';
import { config } from '../server/config.js';
import { TmsClient } from '../server/tmsClient.js';

test('Eval hooks return 404 when ENABLE_EVAL_HOOKS=false', async () => {
  const prev = config.enableEvalHooks;
  config.enableEvalHooks = false;
  const db = new AppDatabase(':memory:');
  const orch = new AgentOrchestrator({ db });
  const app = express();
  app.use(express.json());
  app.use('/api/eval', createEvalRouter(orch));
  const server = app.listen(0);
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/eval/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ awb: 'AWB1', tms_api_key: 'tms_test_1' }),
    });
    assert.equal(res.status, 404);
  } finally {
    config.enableEvalHooks = prev;
    server.close();
    db.close();
  }
});

test('Eval hooks enforce exact JSON contract, never leak tms_api_key, and fail closed if TMS lookup fails', async () => {
  const prev = config.enableEvalHooks;
  config.enableEvalHooks = true;
  const db = new AppDatabase(':memory:');

  class MockEvalTms extends TmsClient {
    override async getNdrByAwb(awb: string) {
      if (awb === 'MISSING_AWB') return null;
      return {
        ndr_id: 'NDR_EV1', awb, brand: 'Wakefit', reason_code: 'CUSTOMER_NOT_REACHABLE',
        courier_remark: 'Phone off', attempt_no: 1, attempted_at: new Date().toISOString(),
        payment_mode: 'COD', cod_amount: 500,
        customer: { name: 'Eval User', phone: '9876543210', preferred_language: 'en' },
        address: { line1: '1 St', city: 'Mumbai', pincode: '400001' }, items: [],
      };
    }
    override async getShipment(): Promise<any> {
      throw new Error('Shipment not found in TMS');
    }
    override async scheduleReattempt(awb: string, date: string, slot: any) {
      return {
        shipment: {
          awb, status: 'REATTEMPT_SCHEDULED', payment_mode: 'COD', opted_out: false,
          address: { line1: '1 St', city: 'Mumbai', pincode: '400001' }, next_attempt: { date, slot },
        },
        idempotencyKey: 'ev_key_1', deduped: false, reconciled: false,
      };
    }
  }

  const orch = new AgentOrchestrator({
    db,
    tmsClientFactory: (key, onEvent) => new MockEvalTms({ apiKey: key, db, onEvent, useSharedLimiter: false }),
  });
  const app = express();
  app.use(express.json());
  app.use('/api/eval', createEvalRouter(orch));
  const server = app.listen(0);
  const port = (server.address() as any).port;
  const base = `http://127.0.0.1:${port}/api/eval`;

  try {
    // 1. Exact start contract
    const r1 = await fetch(`${base}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ awb: 'DLV_EV_1', tms_api_key: 'tms_secret_eval_key_ABC' }),
    });
    assert.equal(r1.status, 200);
    const raw1 = await r1.text();
    assert.ok(!raw1.includes('tms_secret_eval_key_ABC'));
    const j1 = JSON.parse(raw1);
    assert.deepEqual(Object.keys(j1).sort(), ['conversation_id', 'messages']);
    assert.ok(Array.isArray(j1.messages) && typeof j1.messages[0].text === 'string');

    // 2. Exact message contract
    const r2 = await fetch(`${base}/conversations/${j1.conversation_id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'tomorrow morning' }),
    });
    assert.equal(r2.status, 200);
    const j2: any = await r2.json();
    assert.deepEqual(Object.keys(j2), ['messages']);
    assert.ok(typeof j2.messages[0].text === 'string');

    // 3. Missing AWB fails cleanly (NEVER substitutes demo data!)
    const r3 = await fetch(`${base}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ awb: 'MISSING_AWB', tms_api_key: 'tms_secret_eval_key_ABC' }),
    });
    assert.equal(r3.status, 502);
  } finally {
    config.enableEvalHooks = prev;
    server.close();
    db.close();
  }
});
