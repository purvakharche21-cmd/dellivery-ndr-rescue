# Evaluator Walkthrough Preparation

## 1. Explaining a Wrong Reschedule to Ritu (Ops Head)
- Lead with ownership and empathy—never blame the customer or TMS.
- Open the shipment's immutable timeline (`GET /api/conversations/:id`) to show: exact customer message, `INTENT_DETECTED`, `PROPOSAL_CREATED`, `CUSTOMER_CONFIRMED`, `Idempotency-Key`, and TMS response.
- State the concrete root cause (e.g., ambiguous phrasing around midnight IST, stale context before takeover, or operator error).
- Immediately fix the slot in TMS, notify the customer, add the failing utterance to the unseen regression test suite, and confirm zero duplicate courier bookings occurred.

## 2. Five-Day Scoping Trade-offs
- **Hybrid deterministic NLU + optional PII-masked LLM fallback** vs LLM-only: keeps latency sub-second, cost ~₹1.39/rescued (7× under ₹10 cap), and prevents hallucinated discount promises.
- **Single Express + React + `node:sqlite` (WAL)** service vs microservices: zero native build issues, fast iteration, shared in-memory per-tenant 28 rpm limiter, simple Docker/Render deploy.
- **Deferred to Phase 2:** Meta WhatsApp Business API BSP approval, real Razorpay/UPI payment confirmation webhooks, paid Twilio PSTN telephony, managed Postgres, and enterprise SSO.

## 3. Week-1 Real Rollout Metrics
1. Opener delivery & read rate by brand and language.
2. Customer response rate vs 35% manual baseline.
3. Manual QA audit of 50 resolved chats/day across EN, Hinglish, Hindi, and Tamil.
4. Bot → human takeover rate & failure reasons (`write_error`, brand policy, abuse, no reply).
5. `STOP` opt-out rate, safety guardrail blocks, and zero unmasked PII audit hits.
6. p95 TMS latency, `429`/`5xx` retry rate, `SUCCEEDED_RECONCILED` count, and **0** double reschedules.
7. Attempt+1 **actual** delivery success rate (kept distinct from scheduled re-attempts!) and real ₹/rescued shipment.

## 4. Preventing Duplicate TMS Writes
Every mutation builds a tenant-isolated deterministic `Idempotency-Key` (`dlv_${tenantId}_${action}_${sha256(tenantId|awb|action|canonicalJson(payload))}`), acquires a per-`(tenant, awb)` async mutex, checks SQLite `idempotency_log` pre-flight, persists `PENDING` before sending, and sends the exact same key on retries.

## 5. Protecting Customer PII
`maskPii()` redacts API keys, Bearer tokens, names, phones, emails, UPI IDs, card numbers, 6-digit pincodes, street/flat patterns, and landmarks before any LLM call or log write. `tms_api_key` is always stripped from HTTP responses, and `mask=false` is restricted strictly to authenticated `ops_lead`/`desk_agent` sessions.

## 6. Handling Dropped Responses After Successful Writes
Retries reuse the exact same `Idempotency-Key`. If retries end with an ambiguous network/timeout/5xx error, `TmsClient` runs **read-after-write reconciliation** via `GET /v1/shipments/{awb}`. If the expected state is already committed, it marks `SUCCEEDED_RECONCILED` and succeeds cleanly without double-booking.

## 7. What Happens When a Customer Says STOP?
`isOptOutMessage()` runs **first** on every turn (before prompt injection, NLU, LLM, or state machine). It records a permanent `(tenant_id, phone_hash)` entry in `opt_outs`, calls `POST /v1/shipments/{awb}/opt-out`, confirms once, and blocks all future automated replies, reminders, voice calls, manual ops replies, and even new NDRs for the same phone number.

## 8. When the TMS Becomes Unavailable
`TmsClient` backs off with exponential jitter and honors full `Retry-After` headers (no 5-second truncation). If retries exhaust, the write stays recorded as `FAILED` in `idempotency_log`, the agent **never claims the shipment was updated**, preserves the pending proposal, logs `TMS_WRITE_FAILED_ESCALATED`, and hands off to the Ops Desk.

## 9. Why This Architecture?
Built for operational reliability under a legacy 30 rpm flaky TMS and a strict ₹10/rescued finance budget: deterministic state machine + safety guardrails handle structured delivery workflows predictably, SQLite guarantees local transactional idempotency, and optional LLM fallback extends long-tail understanding safely.

## 10. Production-Ready vs Simulated vs External-Dependent
- **Production-Ready:** `TmsClient` (rate limiter, retries, full `Retry-After`, reconciliation, tenant isolation), `NdrPoller`, multilingual agent & state machine, safety guardrails, permanent `STOP`, RBAC session auth, Ops Console, exact eval hooks, 300-case eval harness.
- **Simulated (clearly labeled):** WhatsApp channel (web simulator instead of Meta BSP), simulated outbound voice call demo (`mode: 'simulated_demo'`), demo seed conversations.
- **External / Requires Approval:** Real Twilio PSTN calls (`ENABLE_REAL_VOICE=true` + credentials + consented test numbers), Meta WhatsApp BSP, real UPI webhook verification, managed Postgres / Render persistent disk.
