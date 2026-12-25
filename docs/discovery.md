# Dellivery NDR Rescue — Discovery Note (M1)

**Author:** Forward Deployed Engineer (5-Day Placement)  
**Client Sponsor:** Ritu Malhotra, Head of Last-Mile Operations  
**Stakeholders:** Karan (TMS Engineering), Fatima (NDR Desk Lead, 40-person Gurugram desk)  
**Pilot Scope:** 10 D2C brands · 2,000 NDR sample cohort (Wakefit, Plum, Bewakoof, boAt, Snitch, Sugar Cosmetics, The Souled Store, Lenskart Lite, Bombay Shaving Co, Mamaearth)

---

## 1. Users & Jobs To Be Done

| User | Core Pain Today | Job To Be Done |
|---|---|---|
| **D2C Customer** | Missed phone call from unknown number; language barrier (EN / Hinglish / Hindi Devanagari / Tamil); wants a quick slot, landmark fix, or UPI link instead of cash. | Confirm/fix delivery in under 60 seconds in their own language with zero spam. |
| **NDR Desk Agent (40 staff, Gurugram)** | Calls from spreadsheets after couriers already mark RTO; reaches only ~35%; deals with angry/abusive callers and repeated "never ordered" disputes. | Focus only on escalated/no-reply/complex shipments; see full chat history + timeline; take over cleanly with one click. |
| **Ops Head (Ritu)** | 31% RTO rate on pilot brands; ₹150–₹200 two-way freight loss per RTO; brands churning; cost visibility capped at ₹10/rescued shipment. | Cut RTO below 24%, hit >70% re-attempt success, median resolve <2h, keep automation cost well under ₹10/rescue. |
| **TMS Engineer (Karan)** | Legacy TMS: 30 req/min/key, random 500s, webhooks drop events, un-idempotent retries double-book courier runs. | Guaranteed safe writes (`Idempotency-Key`), paced polling + webhook ingestion, pincode validation before address updates. |

---

## 2. Today's As-Is Process vs Pilot To-Be

**As-Is (Manual Spreadsheet Desk):**
1. Delivery fails (18% of COD orders; in pilot data: 37.9% `CUSTOMER_NOT_REACHABLE`, 23.1% `ADDRESS_ISSUE`, 13.5% `FUTURE_DELIVERY_REQUESTED`, 13.3% `CUSTOMER_REFUSED`, 12.3% `COD_NOT_READY`).
2. Failure sits in TMS until exported to spreadsheet; desk calls manually hours later (often post-cutoff).
3. Only **35%** of customers are reached; many RTO silently, costing ₹150–₹200 each.
4. Manual retries occasionally double-book re-attempts, triggering courier penalties.

**To-Be (AI NDR Rescue):**
1. Hybrid ingestion: `POST /api/webhooks/tms` for real-time + rate-limited paginated polling fallback (`GET /v1/ndr?status=open&page=N&per_page=50`) because webhooks can drop events.
2. Reason-specific WhatsApp-style outreach within minutes in customer's preferred/detected language (`en`, `hinglish`, `hi` Devanagari, `ta` Tamil).
3. Structured slot collection → pincode serviceability check (`GET /v1/pincodes/{pin}`) → IST date validation (0–3 days, no Sundays) → explicit confirmation → idempotent TMS write-back (`Idempotency-Key` + read-after-write reconciliation).
4. Exactly **1 reminder** on silence, then handoff to Ops desk (with optional outbound voice call escalation).
5. Full per-shipment timeline + instant human takeover locking out bot replies.

---

## 3. Success Metrics & Unit Economics

| Metric | Baseline | 4-Week Pilot Target | How Measured |
|---|---|---|---|
| **Pilot Brand RTO Rate** | 31% | **< 24%** | TMS terminal statuses (`RTO_CONFIRMED` / total NDRs) |
| **Re-attempt Success Rate** | ~55% | **> 70%** | Delivered on next courier attempt after AI reschedule |
| **Reach Rate** | 35% (calls) | **> 80%** | Customers engaging on WhatsApp chat within 2h |
| **Median Time to Resolve** | > 6 hours | **< 2 hours** | `first_ndr_event_at` → `tms_writeback_at` (ops console KPI) |
| **Cost per Rescued Shipment** | ~₹28–₹45 (manual desk) | **< ₹10** (hard finance cap) | `(WA template ₹0.80 + LLM tokens + infra ₹0.05) / rescued` |
| **Double-Reschedule Rate** | Non-zero (penalties) | **0%** | `idempotency_log` audit + TMS timeline duplicate check |
| **Safety / Opt-Out Compliance** | Manual | **100%** | 0 unmasked PII in LLM logs; 0 messages post-`STOP`; 0 discount/refund promises |

*Note:* Saving even **7 percentage points** of RTO on 2,000 failed shipments = **140 saved orders × ₹175 avg freight = ₹24,500** saved per cohort (~₹24.5L+ annualized across brands at scale).

---

## 4. Scope vs Non-Scope (5-Day Placement)

**In Scope (Shipped):**
- Resilient TMS client (30 req/min limiter, retry+backoff+jitter, `Retry-After`, pagination, deterministic `Idempotency-Key`, read-after-write reconciliation for dropped write responses).
- Multilingual agent (`en`, `hinglish`, `hi`, `ta`) for all 5 NDR reasons with confirm-before-write, pincode serviceability validation, prepaid link handoff, 1 reminder, polite abuse close, off-topic redirect, no-promise guardrail, and legal `STOP` opt-out.
- Live Ops Console (filters, conversation view, human takeover, per-shipment timeline, metrics, ₹ cost/rescue).
- WhatsApp-style customer web chat simulator + exact automated eval hooks (`ENABLE_EVAL_HOOKS`).
- 300-conversation eval harness (G1), per-brand config (G2), simulated outbound voice call escalation, pincode check, and Devanagari/Tamil script replies (Bonus).

**Explicitly Out of Scope (Phase 2):**
- Real WhatsApp Business API / Meta BSP template approval & Twilio/Exotel live PSTN telephony billing.
- Live Razorpay/UPI payment webhook verification (TMS sandbox generates `payment_link`).
- Modifying courier hub routing / rider beat assignment algorithms.
- Handling returns after delivery (reverse pickup / quality check refunds).
- Full enterprise SSO / RBAC against Dellivery's internal IAM.

---

## 5. Key Risks & Mitigations

| Risk | Severity | Mitigation Built |
|---|---|---|
| **Duplicate reschedule on dropped TMS response** | High | Deterministic `Idempotency-Key` (`sha256(awb\|action\|payload)`) persisted pre-flight + same-key retries + read-after-write `GET /v1/shipments/{awb}` reconciliation. |
| **PII leakage to third-party LLM logs** | High | Regex + contextual masking of phone numbers, addresses, pincodes, emails, and names *before* any LLM call; masked prompt audit log. |
| **False promises (discount/refund/free delivery)** | High | Dual barrier: deterministic policy intent handler + outbound guardrail regex blocking prohibited promises before returning any reply. |
| **Hallucinated/unserviceable pincode or Sunday slot** | Medium | Mandatory `GET /v1/pincodes/{pin}` check before `POST /address`; IST calendar resolver enforcing `0..3` days and rolling Sunday → Monday. |
| **Message spam / legal violation after `STOP`** | High | Immediate `POST /opt-out`, permanent suppression flag checked *first* before every outbound send (including reminders & ops replies). |
| **Silent webhook drops / TMS 30 rpm exhaustion** | Medium | Hybrid webhook + paced paginated poller with shared per-key token bucket and pincode response cache. |

---

## 6. Walkthrough Prep Notes

- **Explaining a wrong reschedule to Ritu (Ops Head):** Own the error without blaming the customer or TMS; pull the per-shipment timeline showing the exact customer turn, extracted slot/IST date, confirmation turn, and `Idempotency-Key`; explain root cause (e.g., ambiguous "kal" across midnight IST or stale human-takeover race), immediately cancel/update via TMS and confirm with the customer, add the failing phrase to the 300-case eval regression suite, and tighten confirmation wording.
- **Scoping trade-offs:** Chose a **hybrid deterministic + optional PII-masked LLM NLU** over LLM-only so latency stays sub-second, cost stays ~₹0.85/rescue (10× under finance's ₹10 cap), and safety guardrails never hallucinate. Used built-in `node:sqlite` + single Express/React deployment over microservices for 5-day speed and zero-ops reliability.
- **Week 1 real rollout metrics:** (1) Delivery & read rate of WhatsApp opener template by brand/language, (2) bot→human takeover rate & reason, (3) reschedule accuracy audit (50 random chats/day), (4) p95 TMS write-back latency & `Idempotency-Key` dedupe hits, (5) `STOP` rate & customer complaint/abuse rate, and (6) early re-attempt delivery success on Attempt+1.
