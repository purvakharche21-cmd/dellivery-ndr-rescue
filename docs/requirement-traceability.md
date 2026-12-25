# Requirement Traceability Matrix

| Req ID | Requirement | Implementation File(s) | Automated Test(s) | Status |
|---|---|---|---|---|
| **M1** | Discovery note (≤2 pages: users, workflow, metrics, scope, risks, trade-offs) | `docs/discovery.md` | Manual length & baseline verification against brief/transcript | PASS |
| **M2.1** | Paginated resumable background poller (all pages, overlap-safe, `ndr_id` dedupe) | `server/poller.ts`, `server/index.ts`, `server/db.ts` | `tests/resilience.test.ts` (multi-page, fail+resume, new NDR on same AWB, repeat dedupe) | PASS |
| **M2.2** | Retries, backoff+jitter, full `Retry-After` (no 5s truncation), 28 rpm limiter | `server/tmsClient.ts` | `tests/tmsClient.test.ts`, `tests/resilience.test.ts` | PASS |
| **M2.3** | Tenant-isolated `Idempotency-Key`, mutex lock, read-after-write reconciliation | `server/tmsClient.ts`, `server/db.ts` | `tests/tmsClient.test.ts`, `tests/resilience.test.ts` | PASS |
| **M3** | Multilingual agent (EN/Hinglish/HI/TA), all 5 reasons, dates, edge cases, 1× reminder | `server/nlu.ts`, `server/agent.ts`, `server/dateUtils.ts` | `npm run eval` (300/300), `tests/unseenEdgeCases.test.ts` (52+), `tests/agent.test.ts` | PASS |
| **M4** | Verified TMS write-backs + full chronological masked per-shipment timeline | `server/agent.ts`, `server/tmsClient.ts`, `server/db.ts` | Live TMS E2E script (`REATTEMPT_SCHEDULED`, `ADDRESS_UPDATED`, `PREPAID_PENDING`, `RTO_CONFIRMED`, `OPT_OUT`) | PASS |
| **M5** | Ops console: filters, chat, takeover lock, manual reply, accurate metrics | `src/components/OpsConsole.tsx`, `server/routes/api.ts`, `server/db.ts` | Live browser QA + `tests/security.test.ts` + API audit | PASS |
| **M6.1** | Server-side auth, RBAC, no hardcoded secrets, stripped `tms_api_key`, restricted `mask=false` | `server/auth.ts`, `server/routes/api.ts`, `server/config.ts` | `tests/security.test.ts` | PASS |
| **M6.2** | PII masking (phones, addresses, pincodes, landmarks, emails, UPI/cards, API keys) | `server/safety.ts`, `server/nlu.ts` | `tests/safety.test.ts`, `tests/security.test.ts` | PASS |
| **M6.3** | No false promises (AI + manual ops), prompt injection defense | `server/safety.ts`, `server/agent.ts`, `server/routes/api.ts` | `tests/safety.test.ts`, `tests/security.test.ts`, `tests/unseenEdgeCases.test.ts` | PASS |
| **M6.4** | Permanent `STOP` compliance across new AWBs/NDRs & restarts | `server/db.ts` (`opt_outs`), `server/agent.ts`, `server/safety.ts` | `tests/agent.test.ts`, `tests/security.test.ts`, live TMS check | PASS |
| **G1** | 300-case eval harness + 50+ independent unseen tests + ₹/rescued | `server/evalHarness.ts`, `server/runEvalCli.ts`, `src/components/EvalHarnessView.tsx`, `tests/unseenEdgeCases.test.ts` | `npm run eval`, `npm test` | PASS |
| **G2** | Brand config (tone, languages, allowed actions, reminders, voice) enforced server-side | `server/brandConfig.ts`, `server/agent.ts`, `server/routes/api.ts`, `src/components/BrandConfigView.tsx` | `tests/unseenEdgeCases.test.ts`, `tests/security.test.ts` | PASS |
| **Eval Hooks** | Exact `POST /api/eval/conversations` & `POST /api/eval/conversations/:id/messages`, default disabled | `server/routes/eval.ts`, `server/config.ts` | `tests/evalHooks.test.ts` + live Render E2E | PASS |
| **Bonus 1** | Real TMS pincode serviceability check (`GET /v1/pincodes/{pin}`) | `server/tmsClient.ts`, `server/agent.ts` | Live TMS E2E (`41102` rejected → `600020`/`560038` accepted) | PASS |
| **Bonus 2** | Native Hindi (Devanagari) & Tamil script replies end-to-end | `server/agent.ts`, `server/dateUtils.ts`, `server/nlu.ts` | `npm run eval` (HI 69/69, TA 49/49) + live TMS E2E | PASS |
| **Bonus 3a** | Simulated outbound voice call escalation (clearly labeled demo) | `server/agent.ts`, `src/components/OpsConsole.tsx` | Live API & browser modal test | PASS |
| **Bonus 3b** | Real Twilio outbound PSTN voice call adapter | `server/voiceProvider.ts` | Implemented behind `ENABLE_REAL_VOICE=true` (awaiting user Twilio credentials & consented test numbers) | BLOCKED |
| **CI** | GitHub Actions build + tests + eval on push | `.github/workflows/ci.yml` | Runs automatically on push to `main` | PASS |
| **Persistence** | Render Free filesystem SQLite persistence across instance replacement | `server/db.ts`, `render.yaml` | Restart persistence tested locally; Render Free lacks durable disk without paid Postgres/disk | PARTIAL |
