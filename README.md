# Dellivery NDR Rescue

**Live Demo:** https://dellivery-ndr-rescue-lala.onrender.com  
**Eval Harness Result:** **300 / 300 (100.0%)** across English, Hinglish, Hindi (देवनागरी), and Tamil (தமிழ்) · **0 safety violations** · **₹1.39 / rescued shipment** (finance cap: ₹10)

An AI-powered **multilingual WhatsApp NDR rescue agent**, **resilient TMS integration client**, and **live Ops Console** built for the **India AI Open — Round 2 (Forward Deployed Engineer Build)**.

Dellivery ships for 2,000 D2C brands with ~18% COD first-attempt failures costing ₹150–₹200 per RTO. This system reaches customers in **English, Hinglish, Hindi (देवनागरी), and Tamil (தமிழ்)**, verifies pincodes and IST delivery windows, confirms before writing back idempotently to the TMS, respects legal `STOP` opt-outs, and gives the Gurugram NDR desk a live takeover console with full timelines and `₹ cost per rescued shipment`.

---

## Feature Status

| Req | Feature | Status |
|---|---|---|
| **M1** | Discovery note (`docs/discovery.md`, ≤ 2 pages) | Done |
| **M2** | Resilient TMS client (28 rpm limiter, backoff+jitter, `Retry-After`, pagination, deterministic `Idempotency-Key`, read-after-write reconciliation) | Done |
| **M3** | Multilingual conversation agent (`en`, `hinglish`, `hi`, `ta`) over WhatsApp-style **web chat simulator** (not Meta BSP) for all 5 NDR reasons, confirm-before-write, pincode check, 1× reminder, polite abuse close, off-topic redirect | Done (Simulated Channel) |
| **M4** | Idempotent TMS write-back + immutable per-shipment timeline | Done |
| **M5** | Live Ops Console (filters, conversation view, human takeover, metrics, ₹/rescued) | Done |
| **M6** | Safety guardrails (PII masking in LLM prompts/logs, zero discount/refund promises, legal `STOP` opt-out) | Done |
| **G1** | Eval harness across all 300 sample conversations + ₹ cost per rescued shipment | Done |
| **G2** | Per-brand config (tone, allowed actions, languages, voice escalation) | Done |
| **Bonus** | Pincode serviceability check before address write | Done (Live TMS) |
| **Bonus** | Native Hindi (देवनागरी) & Tamil (தமிழ்) script replies | Done |
| **Bonus** | Simulated outbound AI voice call escalation with audio preview (`mode: "simulated_demo"`) | Done (Simulated Demo) |
| **Bonus** | Optional real Twilio outbound PSTN voice adapter (`server/voiceProvider.ts`, `ENABLE_REAL_VOICE=true`) | Blocked (Needs Twilio creds & allowlist) |

---

## Automated Evaluation Test Hooks

Enabled via `ENABLE_EVAL_HOOKS=true` (kept **exactly** as specified):

1. **Start conversation:**
   ```http
   POST /api/eval/conversations
   Content-Type: application/json

   { "awb": "DLV...", "tms_api_key": "tms_..." }
   ```
   Returns:
   ```json
   { "conversation_id": "conv_...", "messages": [{ "text": "..." }] }
   ```

2. **Send customer message (blocks until TMS write-back finishes):**
   ```http
   POST /api/eval/conversations/{id}/messages
   Content-Type: application/json

   { "text": "Main ghar pe nahi tha, kal shaam bhej do" }
   ```
   Returns:
   ```json
   { "messages": [{ "text": "..." }] }
   ```

---

## Local Setup

**Prerequisites:** Node.js **≥ 22.5** (uses built-in `node:sqlite`, zero native builds).

```bash
git clone https://github.com/purvakharche21-cmd/dellivery-ndr-rescue.git
cd dellivery-ndr-rescue
npm install
cp .env.example .env
```

### Run in Development
```bash
npm run dev
# Frontend: http://localhost:5173
# Backend:  http://localhost:3001
```

### Build & Run in Production
```bash
npm run build
npm start
```

### Run Tests & 300-Conversation Eval Harness
```bash
npm test
npm run eval
```

---

## Environment Variables (`.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | Express HTTP port |
| `TMS_BASE_URL` | `https://d2fx6o52qv8n2b.cloudfront.net` | Hosted Dellivery TMS sandbox URL |
| `TMS_API_KEY` | *(optional)* | Default tenant key for manual Ops Console sync; eval hooks always use the per-request `tms_api_key` |
| `ENABLE_EVAL_HOOKS` | `false` | Enables `/api/eval/conversations` hooks (explicitly set to `true` in `render.yaml` for grading) |
| `REQUIRE_OPS_AUTH` | `false` | `true` enforces strict bearer-session RBAC; `false` allows masked anonymous evaluator demo |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` | *(optional)* | Enables PII-masked LLM fallback for ambiguous unseen phrasing |
| `ENABLE_TMS_POLLER` | `false` | Optional resumable, paginated background NDR poller |
| `REMINDER_DELAY_SECONDS` | `120` | Delay before sending the single polite reminder |

*(See [`.env.example`](.env.example) for the complete list including `DB_PATH`, `TMS_WEBHOOK_SECRET`, `OPS_SESSION_SECRET`, `OPS_SESSION_TTL_HOURS`, `OPS_USERS_JSON`, `ENABLE_REAL_VOICE`, Twilio variables, `ALLOWED_VOICE_TEST_NUMBERS`, and INR cost parameters.)*

---

## Demo Logins (Ops Console)

By default `REQUIRE_OPS_AUTH=false` so evaluators can open the live link directly in incognito without friction. The `/api/auth/login` endpoint ships with these seeded demo accounts:

| Role | Email | Password |
|---|---|---|
| Ops Head | `ritu@dellivery.example` | `OpsLead@2026` |
| NDR Desk Lead | `fatima@dellivery.example` | `DeskLead@2026` |
| Brand Viewer | `brand@wakefit.example` | `Brand@2026` |

---

## Project Docs

- [`docs/discovery.md`](docs/discovery.md) — M1 Discovery Note (≤ 2 pages)
- [`docs/requirement-traceability.md`](docs/requirement-traceability.md) — Requirement-by-requirement traceability matrix (M1–M6, G1–G2, Bonus)
- [`docs/testing-report.md`](docs/testing-report.md) — Verified test results (300 sample, 53 unseen, fault-injection, live TMS)
- [`docs/evaluator-walkthrough.md`](docs/evaluator-walkthrough.md) — Answers to all 10 evaluator walkthrough questions
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — Mermaid diagram, SQLite data model, idempotency & reconciliation design, trade-offs, Week-1 rollout plan

---

## Persistence & Known Limitations

- **Render Free Filesystem:** Uses built-in `node:sqlite` (WAL mode) with full ACID local durability and restart recovery verified locally. On Render's Free tier, local filesystem storage is **ephemeral across instance replacements/redeploys**. Set `DB_PATH=/var/data/ndr_rescue.db` with a Render persistent disk or migrate to managed Postgres for production durability (no paid infra added without approval).
- **Eval Hooks Default:** `ENABLE_EVAL_HOOKS` defaults to `false` in code; `render.yaml` explicitly sets `ENABLE_EVAL_HOOKS=true` for grading.
- **Voice Escalation:** Clearly labeled `simulated_demo` mode by default. Optional real Twilio adapter (`server/voiceProvider.ts`) is gated behind `ENABLE_REAL_VOICE=true`, Twilio env credentials, and `ALLOWED_VOICE_TEST_NUMBERS`.

---

## AI Usage Log

- **Development Assistant:** Google Antigravity (used for scaffolding TypeScript backend/frontend, writing multilingual NLU regex patterns, unit tests, and documentation; all pilot pack data analysis, TMS sandbox API verification, eval harness runs, and idempotency edge-case tests were executed and verified directly).
- **Runtime AI:** Hybrid design — deterministic multilingual NLU handles structured delivery turns in sub-millisecond time at **₹1.39/rescued shipment** estimated (`₹255 / 183` rescued across the 300-case eval; base per-conversation cost is `₹0.85`, well under finance's ₹10 cap), with an optional PII-masked Gemini/OpenAI fallback (`GEMINI_API_KEY` / `OPENAI_API_KEY`) strictly behind outbound safety guardrails.
