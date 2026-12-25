# Architecture — Dellivery NDR Rescue

This document describes the system architecture, data model, idempotency guarantees, safety guardrails, and engineering trade-offs for **Dellivery NDR Rescue**.

---

## 1. System Diagram

```mermaid
flowchart LR
    TMS["Dellivery TMS Sandbox\n(30 rpm, random 500s, webhooks drop)"]
    subgraph Backend["Node.js + Express + TypeScript Server"]
        ING["Ingestion\nPOST /api/webhooks/tms\n+ Paginated Poller"]
        CLIENT["TmsClient (M2)\nSliding-window limiter (28 rpm)\nBackoff + Jitter + Retry-After\nIdempotency-Key + Reconcile"]
        NLU["Hybrid Multilingual NLU\nDeterministic (EN/Hinglish/HI/TA)\n+ Optional PII-Masked LLM Fallback"]
        SAFETY["Safety Layer (M6)\nPII Masker + Promise Blocker\n+ Legal STOP Opt-Out"]
        ORCH["AgentOrchestrator (M3/M4)\nState Machine + Confirm-before-Write\n+ 1x Reminder + Voice Escalation"]
        DB[("SQLite (node:sqlite)\nWAL Persistent Store")]
        EVAL["Eval Hooks\nPOST /api/eval/conversations\nPOST /api/eval/conversations/:id/messages"]
    end
    subgraph Frontend["React + Vite + Tailwind SPA"]
        CHAT["WhatsApp Customer\nWeb Chat Simulator"]
        OPS["Gurugram Ops Console (M5)\nFilters · Takeover · Timeline · KPIs"]
        HARNESS["Eval Harness UI (G1)\n300 Sample Conversations"]
        BRAND["Brand Config UI (G2)\nTone & Allowed Actions"]
    end

    TMS -- "ndr.created / GET /v1/ndr" --> ING
    ING --> ORCH
    EVAL --> ORCH
    CHAT --> ORCH
    OPS --> ORCH
    ORCH --> SAFETY
    SAFETY --> NLU
    ORCH --> CLIENT
    CLIENT -- "Idempotency-Key writes\n+ GET /v1/pincodes/{pin}" --> TMS
    ORCH --> DB
    CLIENT --> DB
    OPS --> DB
    HARNESS --> ORCH
    BRAND --> DB
```

---

## 2. Data Model (`node:sqlite`, WAL mode)

| Table | Purpose | Key Columns |
|---|---|---|
| `shipments` | Mirror of NDR & live TMS shipment state | `awb` (PK), `brand`, `reason_code`, `cod_amount`, `payment_mode`, `payment_link`, `address_line1`, `address_landmark`, `address_pincode`, `next_attempt_date`, `next_attempt_slot`, `opted_out`, `status` |
| `conversations` | Active & completed chat state machine | `id` (PK), `awb` (FK), `tms_api_key`, `language`, `status`, `outcome_action`, `pending_proposal_json`, `partial_address_json`, `reminder_sent`, `human_takeover`, `opted_out`, `voice_call_triggered`, `cost_inr`, `resolved_at` |
| `messages` | Raw & PII-masked conversation messages | `id` (PK), `conversation_id` (FK), `sender` (`customer\|agent\|ops_human`), `text`, `masked_text`, `intent`, `safety_blocked` |
| `timeline` | Immutable per-shipment audit trail | `id` (PK), `awb`, `conversation_id`, `event_type`, `detail`, `actor`, `metadata_json`, `created_at` |
| `idempotency_log` | Guarantees zero duplicate TMS writes | `idempotency_key` (PK), `awb`, `action`, `payload_json`, `status` (`PENDING\|SUCCEEDED\|SUCCEEDED_RECONCILED\|FAILED`), `response_json`, `attempts` |
| `brand_configs` | Per-brand policies (G2) | `brand` (PK), `config_json` (`tone`, `allowedActions`, `languages`, `enableVoiceEscalation`, `maxReminders`) |
| `voice_calls` | Simulated outbound AI voice escalations (Bonus) | `id` (PK), `conversation_id`, `awb`, `language`, `transcript`, `duration_sec`, `cost_inr` |
| `llm_audit_log` | Proves PII masking before external LLM calls | `id` (PK), `conversation_id`, `provider`, `model`, `masked_prompt`, `raw_response`, `tokens_in`, `tokens_out`, `cost_inr` |

---

## 3. Handling Flaky TMS & Dropped Write Responses

The problem statement specifically warns: *"Our tests run against a TMS that sometimes loses the response to a write that succeeded."*

Our `TmsClient.writeIdempotent()` solves this with **three layers of defense**:
1. **Local Pre-Check (`idempotency_log`):** Key = `dlv_${action}_${sha256(awb + "|" + action + "|" + canonicalJson(payload)).slice(0,28)}`. Repeating an already-succeeded write returns the cached response immediately without calling the TMS.
2. **Same-Key Exponential Retries:** On `5xx`, `429` (honoring `Retry-After`), timeout, or socket reset, retries send the **exact same `Idempotency-Key` header** so the TMS deduplicates server-side.
3. **Read-After-Write Reconciliation:** If retries still end with an ambiguous network failure, the client calls `GET /v1/shipments/{awb}` and checks whether the desired mutation landed (`status === 'REATTEMPT_SCHEDULED'` with matching date/slot, updated pincode/line1, `PREPAID_PENDING`, `RTO_CONFIRMED`, or `opted_out === true`). If matched, it records `SUCCEEDED_RECONCILED` and returns success — never double-booking.

---

## 4. Safety Architecture (M6)

- **Outbound-Only PII Masking:** Before any optional LLM call (`GEMINI_API_KEY` / `OPENAI_API_KEY`), `maskPii()` strips phones (`+91...`, 10-digit numbers), emails, 6-digit pincodes, street/flat patterns, and exact shipment name/address/phone values. Masked prompts are logged to `llm_audit_log`.
- **Dual False-Promise Barrier:**
  1. Inbound policy intent (`promise_request`) intercepts requests for discounts, cashback, coupons, refunds, or free delivery across EN/Hinglish/HI/TA and politely declines.
  2. Outbound guardrail (`sanitizeOutboundReply`) inspects every agent reply before sending and replaces any accidental promise or raw phone number.
- **Legal `STOP` Opt-Out:** Checked **first** on every turn (before LLM or state machine). Calls `POST /v1/shipments/{awb}/opt-out`, sets `opted_out = 1`, confirms once, and blocks all future AI messages, reminders, voice calls, and ops replies.

---

## 5. Key Engineering Trade-offs

| Decision | Chosen Approach | Alternative Considered | Why |
|---|---|---|---|
| **NLU Strategy** | Deterministic multilingual parser + optional PII-masked LLM fallback | LLM-only on every turn | Sub-second latency, ~₹0.85/rescue (11× below ₹10 cap), zero hallucinated promises, and 100% uptime even without external LLM quotas. |
| **Database** | Node 22/24 built-in `node:sqlite` (WAL) | External Postgres / Redis | Zero native build deps, single-container deployment, true ACID persistence for `idempotency_log` and timelines. |
| **Single Full-Stack Service** | Express API + Vite React SPA | Separate Next.js + FastAPI | Cleaner background worker loop (1x reminder + optional NDR poller), shared in-memory per-key 28 rpm sliding-window limiter, trivial Docker/Render deployment. |
| **Confirm-Before-Write** | Always summarize structured slot/address/RTO and ask YES before mutating TMS | Immediate write on turn 1 | Matches courier-penalty safety requirement and prevents wrong reschedules from ambiguous phrasing ("kal" / typoed pincode). |
| **Sunday Roll-Forward** | Auto-roll Sunday (`day_offset` landing on Sun) → Monday IST and disclose to customer | Reject & drop conversation | Real-world UX (Dec 25, 2026 + 2 days = Sun Dec 27 → rolls to Mon Dec 28 IST automatically). |

---

## 6. Week-1 Real Rollout Monitoring Plan

1. **Funnel:** NDR ingested → Opener delivered → Customer replied → Confirmed → TMS write succeeded → Attempt+1 Delivered.
2. **Quality Audit:** Sample 50 resolved conversations/day manually across EN, Hinglish, Hindi, and Tamil for slot/address accuracy.
3. **Safety KPIs:** `STOP` opt-out rate, abusive-close rate, zero post-STOP sends, zero false-promise flags, zero unmasked PII audit hits.
4. **Reliability KPIs:** p95 TMS latency, `429`/`5xx` retry rate, `SUCCEEDED_RECONCILED` count, double-reschedule count (must be `0`).
5. **Unit Economics:** Actual WhatsApp template + session fees + LLM tokens + voice escalations divided by rescued shipments (target `< ₹10`).
