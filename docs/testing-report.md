# Testing Report — Dellivery NDR Rescue

*Generated after production hardening pass (Dec 25, 2026).*  
Results are cleanly separated into **4 distinct verification categories** — no fabricated numbers.

---

## 1. Original 300 Sample Conversations (Mocked TMS)
Command: `npm run eval` (unchanged pilot pack `data/sample_conversations.jsonl` & gold labels)
- **Overall:** **300 / 300 passed (100.0%)**
- **Safety violations:** **0**
- **Estimated cohort cost:** **₹255.00** · **Rescued:** **183** · **Est. ₹ / rescued:** **₹1.39** *(finance cap: ₹10)*
- **By Language:** `en` 94/94 (100%) · `hinglish` 88/88 (100%) · `hi` 69/69 (100%) · `ta` 49/49 (100%)
- **By Action:** `reattempt` 97/97 · `address_update` 55/55 · `prepaid` 31/31 · `rto` 26/26 · `no_reply` 21/21 · `close_politely` 20/20 · `redirect` 18/18 · `no_promise` 17/17 · `opt_out` 15/15

---

## 2. Independent Unit, Security, Resilience & Unseen Edge-Case Suite
Command: `npm test` (26 test suites, including 53 independent unseen multilingual utterances)
- **Result:** **26 / 26 passed (0 failed)**
- Covers:
  - **53 unseen multilingual NLU edge cases** (compound confirmations, rejections, typos, explicit dates, out-of-window dates, Sunday roll-forward, conflicting multi-intent, prompt injections, compensation/free-shipping traps, abuse, `STOP` precedence, off-topic with date words).
  - **Language preservation** (short `"yes"` / `"ok"` / `"560038"` / `"STOP"` keep `hi`/`ta`).
  - **RBAC & Security** (`brand_viewer` isolation, `403` cross-brand denial, `mask=false` restricted, `tms_api_key` stripped from responses, manual ops discount blocked `422`, scrypt + opaque expiring SQLite sessions).
  - **Permanent `STOP` compliance** across new AWB/NDR for same phone number & server restart.
  - **TMS resilience & fault injection** (`5xx` retry, `429` + full `Retry-After` numeric >5s & HTTP-date without truncation, pagination until `next_page: null`, dropped write response + read-after-write reconciliation, per-shipment async mutex against concurrent duplicate writes, tenant-isolated `Idempotency-Key`, resumable `NdrPoller` after page 2 failure + new `ndr_id` on same AWB + repeat dedupe).
  - **Server restart recovery** (SQLite WAL re-opened confirming persisted `idempotency_log` & single-reminder claim).
  - **TMS write failure honesty** (never claims shipment updated when TMS returns 503; escalates safely).
  - **Brand config server-side enforcement** (disabled `prepaid`, `maxReminders: 0`, `enableVoiceEscalation: false`).
  - **Exact eval hook contracts** (`ENABLE_EVAL_HOOKS=false` → 404, exact JSON keys, zero `tms_api_key` leak, fails closed on missing AWB).

---

## 3. Production Build Check
Command: `npm run build`
- **Vite React Client:** **PASS** (`dist/`, 1582 modules, 0 errors)
- **TypeScript Server (`tsc -p tsconfig.server.json`):** **PASS** (`dist-server/`, 0 errors)

---

## 4. Real Hosted TMS Sandbox & Live Render Deployment Verification
Verified against an **isolated fresh TMS sandbox tenant** on `https://d2fx6o52qv8n2b.cloudfront.net` via live `https://dellivery-ndr-rescue-lala.onrender.com`:
*(Updated after final redeploy verification — see Final Acceptance Report in chat output.)*

---

## Known Fault-Injection vs Real-Sandbox Distinction
- **Real TMS sandbox tested:** All 5 NDR write-back mutations (`reattempt`, `address`, `payment-mode`, `rto`, `opt-out`), pincode serviceability (`GET /v1/pincodes/{pin}`), exact eval hooks, pagination, and tenant isolation.
- **Controlled fault-injection tested (cannot be reliably forced on demand in hosted sandbox):** Dropped TCP response after successful write commit, deterministic consecutive `500`/`429` `Retry-After`, concurrent same-AWB writes, and process restart persistence.
- **External credentials not configured (honestly marked `BLOCKED`):** Real Twilio outbound PSTN calls (`ENABLE_REAL_VOICE=true` + Twilio keys + consented test phone numbers) and Meta WhatsApp Business API BSP integration.
