# Dellivery NDR Rescue — Discovery Note (M1)

**Author:** Forward Deployed Engineer (5-Day Placement)  
**Sponsor:** Ritu Malhotra, Head of Last-Mile Operations  
**Stakeholders:** Karan (TMS Engineering), Fatima (NDR Desk Lead, 40-person Gurugram desk)  
**Pilot Cohort:** 10 D2C brands · 2,000 COD NDR events (Wakefit, Plum, Bewakoof, boAt, Snitch, Sugar Cosmetics, The Souled Store, Lenskart Lite, Bombay Shaving Co, Mamaearth)

---

## 1. Users & Stakeholders

| Stakeholder | Current Pain | Core Job To Be Done |
|---|---|---|
| **D2C Customer** | Missed courier call; language barrier (EN / Hinglish / Hindi Devanagari / Tamil); wants a fast slot, landmark fix, or prepaid link. | Resolve failed delivery in < 60s in their own language, max 1 reminder, instant `STOP` opt-out. |
| **NDR Desk Agent (40 staff)** | Manual calling from spreadsheets post-cutoff; ~35% reach; handles angry/abusive callers and repeated "not ordered" disputes. | Handle only escalations/no-replies with full chat history, timeline, and 1-click takeover. |
| **Ops Head (Ritu)** | 31% pilot RTO rate; ₹150–₹200 two-way freight loss per RTO; brands churning; ₹10/rescued automation cap. | Cut RTO < 24%, re-attempt success > 70%, median resolve < 2h, cost < ₹10/rescued. |
| **TMS Engineer (Karan)** | Legacy TMS: 30 rpm/key, random 500s, dropped webhooks, un-idempotent retries double-book couriers. | Guaranteed idempotent writes (`Idempotency-Key`), paced polling + webhook, pincode check before address write. |

---

## 2. Current Manual Workflow vs Pilot Workflow

**As-Is (Client Brief & Kick-off):**
- ~18% of COD shipments fail on first attempt. Pilot cohort breakdown (from `ndr_events.jsonl`, `n=2,000`): `CUSTOMER_NOT_REACHABLE` 37.9% (757), `ADDRESS_ISSUE` 23.1% (462), `FUTURE_DELIVERY_REQUESTED` 13.5% (270), `CUSTOMER_REFUSED` 13.3% (266), `COD_NOT_READY` 12.3% (245). Avg COD value: ₹926 (₹199–₹1,649). `preferred_language` is `null` in 613/2,000 events.
- Gurugram desk calls manually from spreadsheets; reaches ~35%, often after courier marks RTO. Manual retries sometimes double-book re-attempts, incurring courier penalties.

**To-Be (Shipped Pilot):**
- **Ingestion:** `POST /api/webhooks/tms` + overlap-safe, resumable, fully paginated poller (`GET /v1/ndr?status=open&page=N&per_page=50`) with `(tenant_id, ndr_id)` dedupe.
- **Outreach:** Reason-specific WhatsApp-style chat in EN/Hinglish/Hindi/Tamil; detects language dynamically on first reply without switching on `"yes"` or pincode digits.
- **Validation & Write-Back:** Mandatory `GET /v1/pincodes/{pin}` before address updates; IST window (`0..3` days, no Sundays); confirm-before-write; tenant-isolated `Idempotency-Key` + read-after-write reconciliation for dropped write responses.
- **Compliance & Escalation:** Immediate permanent `STOP` opt-out (`POST /opt-out` + phone-hash suppression across new NDRs), zero false promises, max **1 reminder** (atomic DB claim), polite abuse close, human takeover lock, and optional voice escalation.

---

## 3. Success Metrics (4-Week Pilot)

| Metric | Baseline (Source) | 4-Week Target | How Measured |
|---|---|---|---|
| **Pilot Brand RTO Rate** | 31% *(client brief)* | **< 24%** | Terminal `RTO_CONFIRMED` / total NDRs |
| **Re-attempt Delivery Success** | ~55% *(assumption; not in brief)* | **> 70%** | Delivered / scheduled re-attempts *(tracked as `null` until delivery feed wired)* |
| **Customer Reach / Response Rate** | 35% reach *(client brief, calls)* | **> 80%** reach | `responded` (customer msgs > 0) / `contacted` |
| **Median Time to Resolve** | > 6h *(assumption; brief notes post-cutoff)* | **< 2h** | `created_at` → `resolved_at` in SQLite |
| **Cost per Rescued Shipment** | ₹28–₹45 *(assumption, manual desk)* | **< ₹10** *(finance cap)* | Est. `(WA ₹0.80 + infra ₹0.05 + LLM tokens) / rescued` (**₹1.39** in 300-case eval) |
| **Double-Reschedule Rate** | Non-zero *(kick-off call)* | **0%** | `idempotency_log` + per-shipment mutex |
| **Safety & Opt-Out Compliance** | Manual | **100%** | 0 unmasked PII in LLM logs; 0 post-`STOP` sends; 0 discount/refund promises |

*Financial impact (illustrative):* Reducing RTO by 7 percentage points on 2,000 failed orders avoids ~140 RTOs × ₹175 midpoint freight = **₹24,500** saved per cohort.

---

## 4. Scope vs Non-Scope (5-Day Placement)

- **In Scope:** Resilient TMS client (28 rpm limiter, backoff+jitter, full `Retry-After`, pagination, tenant-isolated idempotency, reconciliation); EN/Hinglish/HI/TA agent for all 5 NDR reasons + edge cases; write-back & full timeline; Ops Console with RBAC + takeover + metrics; safety & permanent `STOP`; 300-case eval harness + 52+ unseen tests; per-brand config; live pincode check; Hindi/Tamil script; simulated voice demo (plus optional Twilio adapter behind `ENABLE_REAL_VOICE`).
- **Out of Scope (Phase 2):** Meta WhatsApp Business API template approval & BSP billing; live Razorpay/UPI payment confirmation webhooks; paid Twilio/Exotel PSTN provisioning & DLT/regulatory clearance; rider routing; reverse-pickup refunds; managed Postgres/enterprise SSO.

---

## 5. Key Risks & 5-Day Trade-offs

| Risk | Mitigation Implemented |
|---|---|
| Duplicate reschedule on dropped TMS response | Pre-flight `idempotency_log`, tenant-isolated `Idempotency-Key`, per-`(tenant, awb)` mutex, same-key retries, read-after-write `GET /v1/shipments/{awb}` reconciliation. |
| PII leakage to LLM or public APIs | `maskPii()` redacts names, phones, emails, pincodes, addresses, landmarks, UPI/cards, API keys; `tms_api_key` stripped from responses; `mask=false` restricted to authenticated desk/lead roles. |
| False discount/refund/compensation promises | Inbound policy intent + outbound `sanitizeOutboundReply()` enforced on AI replies **and** manual ops replies. |
| Unserviceable pincode / Sunday / out-of-window date | Mandatory TMS pincode check (fail-closed); IST validator discloses unavailable dates and requests confirmation before writing. |
| Ephemeral disk on Render Free | WAL SQLite works cleanly for demo/eval; documented limitation — Phase 2 moves to Postgres or Render persistent disk (no paid infra added without approval). |

*5-day trade-off:* Built a **hybrid deterministic NLU + optional PII-masked LLM fallback** in a single Express/React/SQLite service instead of LLM-only microservices — delivering sub-second latency, ₹1.39/rescued cost, zero hallucinated promises, and low operational overhead. *(Walkthrough Q&A moved to `docs/evaluator-walkthrough.md` to stay within 2 pages.)*
