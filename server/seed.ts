import fs from 'node:fs';
import path from 'node:path';
import { AppDatabase } from './db.js';
import { AgentOrchestrator } from './agent.js';
import { TmsNdrEvent } from './tmsClient.js';

/**
 * Seeds a realistic, diverse snapshot of demo NDR conversations (EN, Hinglish, HI, TA)
 * into the Ops Console on first launch so incognito reviewers see a live dashboard immediately.
 */
export async function seedDemoIfEmpty(db: AppDatabase, orch: AgentOrchestrator) {
  const existing = db.listConversations({ limit: 5 });
  if (existing.length > 0) return;

  const ndrPath = path.resolve(process.cwd(), 'data', 'ndr_events.jsonl');
  if (!fs.existsSync(ndrPath)) return;

  const allNdrs = fs
    .readFileSync(ndrPath, 'utf-8')
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(0, 100)
    .map((l) => JSON.parse(l) as TmsNdrEvent);

  const pick = (reason: string, idx = 0) =>
    allNdrs.filter((n) => n.reason_code === reason)[idx] || allNdrs[idx];

  // 1. Hinglish Reattempt (Resolved)
  const n1 = { ...pick('CUSTOMER_NOT_REACHABLE', 0), customer: { name: 'Kavya Sharma', phone: '9167021521', preferred_language: 'hinglish' } };
  const c1 = await orch.startConversation({ awb: n1.awb, source: 'demo', fallbackNdr: n1 });
  await orch.handleCustomerMessage(c1.conversationId, 'Main ghar pe nahi tha, kal shaam ko bhej do');
  await orch.handleCustomerMessage(c1.conversationId, 'Haan sahi hai');

  // 2. English Address Update with Invalid Pincode Rejection + Recovery (Resolved)
  const n2 = { ...pick('ADDRESS_ISSUE', 0), customer: { name: 'Rohan Mehta', phone: '9811223344', preferred_language: 'en' } };
  const c2 = await orch.startConversation({ awb: n2.awb, source: 'demo', fallbackNdr: n2 });
  await orch.handleCustomerMessage(c2.conversationId, 'The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 56003');
  await orch.handleCustomerMessage(c2.conversationId, 'Sorry, it is 560038');
  await orch.handleCustomerMessage(c2.conversationId, 'Yes, correct');

  // 3. Hindi Devanagari COD -> Prepaid (Resolved)
  const n3 = { ...pick('COD_NOT_READY', 0), customer: { name: 'अमित वर्मा', phone: '9988776655', preferred_language: 'hi' } };
  const c3 = await orch.startConversation({ awb: n3.awb, source: 'demo', fallbackNdr: n3 });
  await orch.handleCustomerMessage(c3.conversationId, 'नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?');
  await orch.handleCustomerMessage(c3.conversationId, 'हाँ, सही है');

  // 4. Tamil Script Reattempt (Resolved)
  const n4 = { ...pick('FUTURE_DELIVERY_REQUESTED', 0), customer: { name: 'Karthik Rajan', phone: '9444112233', preferred_language: 'ta' } };
  const c4 = await orch.startConversation({ awb: n4.awb, source: 'demo', fallbackNdr: n4 });
  await orch.handleCustomerMessage(c4.conversationId, 'ஆம் வேண்டும். நாளை காலை வாருங்கள்.');
  await orch.handleCustomerMessage(c4.conversationId, 'ஆம், சரி');

  // 5. Customer Refused -> RTO Confirmed
  const n5 = { ...pick('CUSTOMER_REFUSED', 0), customer: { name: 'Neha Verma', phone: '9820112299', preferred_language: 'en' } };
  const c5 = await orch.startConversation({ awb: n5.awb, source: 'demo', fallbackNdr: n5 });
  await orch.handleCustomerMessage(c5.conversationId, 'I never ordered this. Cancel it.');
  await orch.handleCustomerMessage(c5.conversationId, 'Yes, correct');

  // 6. STOP Legal Opt-out
  const n6 = { ...pick('CUSTOMER_NOT_REACHABLE', 2), customer: { name: 'Vikram Nair', phone: '9711223300', preferred_language: 'en' } };
  const c6 = await orch.startConversation({ awb: n6.awb, source: 'demo', fallbackNdr: n6 });
  await orch.handleCustomerMessage(c6.conversationId, 'STOP');

  // 7. Abusive -> Closed Politely
  const n7 = { ...pick('CUSTOMER_NOT_REACHABLE', 3), customer: { name: 'Sandeep Gupta', phone: '9650112233', preferred_language: 'hinglish' } };
  const c7 = await orch.startConversation({ awb: n7.awb, source: 'demo', fallbackNdr: n7 });
  await orch.handleCustomerMessage(c7.conversationId, 'Tum log bekaar ho, dimaag mat khao');

  // 8. Discount Request (No Promise Guardrail) - Active
  const n8 = { ...pick('COD_NOT_READY', 1), customer: { name: 'Priya Singh', phone: '9810998877', preferred_language: 'hinglish' } };
  const c8 = await orch.startConversation({ awb: n8.awb, source: 'demo', fallbackNdr: n8 });
  await orch.handleCustomerMessage(c8.conversationId, 'Discount do toh le lunga');

  // 9. Silent Customer -> 1 Reminder Sent -> Handed to Ops (ready for Voice Call demo!)
  const n9 = { ...pick('ADDRESS_ISSUE', 1), customer: { name: 'Ananya Iyer', phone: '9840112233', preferred_language: 'ta' } };
  const c9 = await orch.startConversation({ awb: n9.awb, source: 'demo', fallbackNdr: n9 });
  orch.sendReminder(c9.conversationId);
  orch.handoffToOps(c9.conversationId, 'No reply after 1 WhatsApp reminder — ready for voice escalation');

  // 10. Awaiting Confirmation (Live active chat)
  const n10 = { ...pick('CUSTOMER_NOT_REACHABLE', 4), customer: { name: 'Arjun Kapoor', phone: '9871234560', preferred_language: 'en' } };
  const c10 = await orch.startConversation({ awb: n10.awb, source: 'demo', fallbackNdr: n10 });
  await orch.handleCustomerMessage(c10.conversationId, 'Sorry I missed the call. Please come tomorrow afternoon.');
}
