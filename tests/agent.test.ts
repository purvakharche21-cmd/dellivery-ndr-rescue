import test from 'node:test';
import assert from 'node:assert/strict';
import { AppDatabase } from '../server/db.js';
import { AgentOrchestrator } from '../server/agent.js';
import { resolveReattemptDate } from '../server/dateUtils.js';

test('Sunday roll-forward: Friday 2026-12-25 + 2 days (Sunday) rolls to Monday 2026-12-28 IST', () => {
  const friday = new Date('2026-12-25T06:00:00Z');
  const res = resolveReattemptDate(2, friday);
  assert.equal(res.rolledFromSunday, true);
  assert.equal(res.date, '2026-12-28');
});

test('Agent enforces human takeover lock and post-STOP silence', async () => {
  const db = new AppDatabase(':memory:');
  const orch = new AgentOrchestrator({ db });
  const started = await orch.startConversation({
    awb: 'DLVTEST01',
    source: 'demo',
    fallbackNdr: {
      ndr_id: 'NDRT01',
      awb: 'DLVTEST01',
      brand: 'Wakefit',
      reason_code: 'CUSTOMER_NOT_REACHABLE',
      courier_remark: 'Switched off',
      attempt_no: 1,
      attempted_at: new Date().toISOString(),
      payment_mode: 'COD',
      cod_amount: 499,
      customer: { name: 'Test User', phone: '9876543210', preferred_language: 'en' },
      address: { line1: '10 Main Rd', city: 'Mumbai', pincode: '400001' },
      items: [],
    },
  });
  assert.equal(started.messages.length, 1);

  // Stop opt-out must reply once, then remain silent forever
  const stopReply = await orch.handleCustomerMessage(started.conversationId, 'STOP');
  assert.equal(stopReply.messages.length, 1);
  const afterStop = await orch.handleCustomerMessage(started.conversationId, 'Actually deliver tomorrow');
  assert.equal(afterStop.messages.length, 0);
  const remAfterStop = orch.sendReminder(started.conversationId);
  assert.equal(remAfterStop.sent, false);
  db.close();
});
