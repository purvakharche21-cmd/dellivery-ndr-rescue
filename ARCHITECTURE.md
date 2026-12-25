# Architecture — Dellivery NDR Rescue

This document describes the system architecture, current SQLite data model, tenant-isolated idempotency & reconciliation guarantees, security/safety controls, and engineering trade-offs matching the deployed implementation.

---

## 1. System Diagram

```mermaid
flowchart LR
    TMS["Dellivery TMS Sandbox\n(30 rpm, random 500s, webhooks drop)"]
    subgraph Backend["Node.js + Express + TypeScript Server"]
        ING["Ingestion\nPOST /api/webhooks/tms\n+ Resumable Paginated NdrPoller"]
        CLIENT["TmsClient (M2)\nSliding-window limiter (28 rpm)\nBackoff + Jitter + Full Retry-After\nTenant Idempotency-Key + Mutex + Reconcile"]
        NLU["Hybrid Multilingual NLU\nDeterministic (EN/Hinglish/HI/TA)\n+ Optional PII-Masked LLM Fallback"]
        SAFETY["Safety & Auth Layer (M6)\nRBAC (scrypt + Sessions) + PII Masker\nPrompt Injection + Promise Blocker + STOP"]
        ORCH["AgentOrchestrator (M3/M4)\nState Machine + Confirm-before-Write\n+ Atomic 1x Reminder + Voice Escalation"]
        DB[("SQLite (node:sqlite)\nWAL Store (12 tables)")]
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
    CLIENT -- "Tenant Idempotency-Key writes\n+ GET /v1/pincodes/{pin}" --> TMS
    ORCH --> DB
    CLIENT --> DB
    OPS --> DB
    HARNESS --> ORCH
    BRAND --> DB
```

---

## 2. Data Model (`node:sqlite`, WAL mode — 12 tables)

| Table | Purpose | Key Columns |
|---|---|---|
| `shipments` | Mirror of NDR & live TMS shipment state | `awb` (PK), `tenant_id`, `ndr_id`, `brand`, `reason_code`, `cod_amount`, `payment_mode`, `payment_link`, `address_line1`, `address_landmark`, `address_pincode`, `next_attempt_date`, `next_attempt_slot`, `opted_out`, `delivered`, `source`, `status` |
| `conversations` | Active & completed chat state machine | `id` (PK), `awb` (FK), `tenant_id`, `ndr_id`, `tms_api_key` *(stored server-side only; always stripped from API responses)*, `language`, `status`, `outcome_action`, `pending_proposal_json`, `partial_address_json`, `reminder_sent`, `human_takeover`, `opted_out`, `voice_call_triggered`, `cost_inr`, `write_error`, `source`, `resolved_at` |
| `messages` | Raw & PII-masked conversation messages | `id` (PK), `conversation_id` (FK), `sender` (`customer\|agent\|ops_human\|system`), `text`, `masked_text`, `intent`, `safety_blocked` |
| `timeline` | Immutable per-shipment audit trail | `id` (PK), `awb`, `tenant_id`, `conversation_id`, `event_type`, `detail`, `actor`, `metadata_json`, `created_at` |
| `idempotency_log` | Tenant-isolated write dedupe & recovery | `idempotency_key` (PK), `tenant_id`, `awb`, `action`, `payload_json`, `status` (`PENDING\|SUCCEEDED\|SUCCEEDED_RECONCILED\|FAILED`), `response_json`, `attempts` |
| `ndr_events` | Exact NDR-level webhook/poller deduplication | `(tenant_id, ndr_id)` (PK), `awb`, `conversation_id`, `reason_code`, `received_at` |
| `opt_outs` | Permanent phone-level `STOP` suppression | `(tenant_id, phone_hash)` (PK), `awb`, `reason`, `created_at` |
| `sessions` | Server-side expiring RBAC sessions | `token_hash` (PK), `email`, `name`, `role`, `brand`, `expires_at`, `created_at` |
| `poller_state` | Resumable background polling cursor | `tenant_id` (PK), `last_page`, `last_status`, `total_ingested`, `last_error`, `updated_at` |
| `brand_configs` | Per-brand policies (G2) | `brand` (PK), `config_json` (`tone`, `allowedActions`, `languages`, `enableVoiceEscalation`, `maxReminders`, `customSignoff`) |
| `voice_calls` | Outbound voice escalations (Bonus) | `id` (PK), `conversation_id`, `awb`, `language`, `mode` (`simulated_demo\|twilio_real`), `status`, `provider_call_sid`, `transcript`, `duration_sec`, `cost_inr` |
| `llm_audit_log` | Proves PII masking before external LLM calls | `id` (PK), `conversation_id`, `provider`, `model`, `masked_prompt`, `raw_response`, `tokens_in`, `tokens_out`, `cost_inr` |

---

## 3. Tenant-Isolated Idempotency & Dropped Write Responses

The problem statement warns: *"Our tests run against a TMS that sometimes loses the response to a write that succeeded."*

`TmsClient.writeIdempotent()` implements **four layers of defense**:
1. **Per-`(tenant, awb)` Async Mutex (`withShipmentLock`):** Serializes concurrent mutations on the same shipment to eliminate duplicate or contradictory writes.
2. **Tenant-Isolated Pre-Check (`idempotency_log`):** Key = `dlv_${tenantId}_${action}_${sha256(tenantId + "|" + awb + "|" + action + "|" + canonicalJson(payload)).slice(0,28)}`, where `tenantId = "t_" + sha256(apiKey).slice(0,12)`. Two tenants sharing an AWB never collide or read each other's cached response.
3. **Same-Key Exponential Retries & Full `Retry-After`:** On `5xx`, `429` (honoring numeric seconds and HTTP-date `Retry-After` up to 120s without 5s truncation), timeout, or socket reset, retries send the **exact same `Idempotency-Key` header** so the TMS deduplicates server-side.
4. **Read-After-Write Reconciliation:** If retries still end in an ambiguous failure, the client calls `GET /v1/shipments/{awb}` and verifies the expected state (`REATTEMPT_SCHEDULED` with matching date/slot, updated pincode/line1, `PREPAID_PENDING`, `RTO_CONFIRMED`, or `opted_out === true`). If matched, it records `SUCCEEDED_RECONCILED` and succeeds cleanly without double-booking.

*(Background ingestion uses `NdrPoller` with overlap prevention, `poller_state` resume after transient failures, and `(tenant_id, ndr_id)` deduplication so legitimate new NDRs for an existing AWB are still processed.)*

---

## 4. Security & Safety Architecture (M6)

- **Authentication & RBAC (`server/auth.ts`):** `scrypt` + `timingSafeEqual` password verification, opaque 32-byte server-side expiring sessions persisted in `sessions`, and role enforcement (`ops_lead`, `desk_agent`, `brand_viewer` scoped strictly to their assigned brand). `conversations.tms_api_key` is stripped from every API response, and `mask=false` is restricted strictly to authenticated `ops_lead`/`desk_agent` sessions.
- **PII Masking (`server/safety.ts`):** Before any optional LLM call (`GEMINI_API_KEY` / `OPENAI_API_KEY`) or masked log/timeline write, `maskPii()` redacts API keys, Bearer tokens, names, phone numbers, emails, UPI IDs, card numbers, 6-digit pincodes, street/flat patterns, and landmarks. Masked prompts are logged to `llm_audit_log`.
- **Prompt Injection Defense & Dual False-Promise Barrier:**
  1. `isPromptInjection()` blocks attempts to override system policy, disable opt-out, or reveal API keys before normal intent routing.
  2. Inbound policy intent (`promise_request`) intercepts discount, refund, compensation, cashback, or free-delivery requests across EN/Hinglish/HI/TA.
  3. Outbound guardrail (`sanitizeOutboundReply`) inspects **both** AI replies and **manual operator replies** (`ops-reply`), blocking forbidden promises, API key leaks, and raw phone numbers.
- **Permanent `STOP` Opt-Out Compliance:** Checked before policy/state logic on every turn. Calls `POST /v1/shipments/{awb}/opt-out`, confirms once, and blocks all future automated replies, reminders (atomic `claimReminder`), voice calls, manual ops replies, and returning control to AI. For `live`/`demo` sources, `(tenant_id, phone_hash)` is stored permanently in `opt_outs` so new NDRs/AWBs for the same phone stay suppressed; for `eval` source, suppression is isolated per AWB because the hosted TMS sandbox reuses a hardcoded dummy phone across unrelated test NDRs.

---

## 5. Key Engineering Trade-offs

| Decision | Chosen Approach | Alternative Considered | Why |
|---|---|---|---|
| **NLU Strategy** | Deterministic multilingual parser + optional PII-masked LLM fallback | LLM-only on every turn | Sub-second latency, **₹1.39/rescued** (7× below ₹10 cap; 300/300 eval), zero hallucinated promises, and 100% availability without LLM quota. |
| **Database** | Node 22/24 built-in `node:sqlite` (WAL) | External Postgres / Redis | Zero native build deps, single-container deploy, ACID persistence for `idempotency_log`, `opt_outs`, `sessions`, and timelines. *(Note: Render Free filesystem is ephemeral across instance replacements; migrate to persistent disk/Postgres in production.)* |
| **Single Full-Stack Service** | Express API + Vite React SPA | Separate Next.js + FastAPI | Cleaner background worker loops (atomic 1× reminder + resumable poller), shared per-tenant 28 rpm sliding-window limiter, trivial Render deploy. |
| **Confirm-Before-Write** | Always summarize structured slot/address/RTO and ask YES before mutating TMS | Immediate write on turn 1 | Prevents wrong reschedules / courier penalties from ambiguous phrasing or typoed pincodes. |
| **Sunday & Window Handling** | Explicit IST (`UTC+05:30`) validation (`0..3` days, no Sunday); discloses adjustments and requests confirmation | Silent date change or dead-end drop | Handles real dates cleanly (e.g., Fri Dec 25, 2026 + 2 days = Sun Dec 27 → suggests Mon Dec 28 IST). |
| **Voice Escalation** | Clearly labeled `simulated_demo` mode + gated real Twilio adapter (`ENABLE_REAL_VOICE=true`) | Unlabeled fake call or paid provisioning without approval | Honest demo UX with zero unapproved billing; ready for consented real PSTN tests when credentials are supplied. |

---

## 6. Week-1 Real Rollout Monitoring Plan

1. **Funnel:** NDR ingested → Opener delivered → Customer replied (`responded`) → Confirmed → TMS write succeeded → Attempt+1 Delivered (`delivered` tracked separately from scheduled re-attempts).
2. **Quality Audit:** Sample 50 resolved conversations/day manually across EN, Hinglish, Hindi, and Tamil for slot/address accuracy.
3. **Safety KPIs:** `STOP` opt-out rate, prompt-injection & abuse rates, zero post-`STOP` sends, zero false-promise flags, zero unmasked PII audit hits.
4. **Reliability KPIs:** p95 TMS latency, `429`/`5xx` retry rate, `SUCCEEDED_RECONCILED` count, `FAILED` write escalations, and double-reschedule count (must be `0`).
5. **Unit Economics:** Actual WhatsApp template + session fees + LLM tokens + voice escalations divided by rescued shipments (target `< ₹10`).
