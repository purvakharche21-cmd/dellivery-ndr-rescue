import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { config } from './config.js';
import { getDb } from './db.js';
import { AgentOrchestrator } from './agent.js';
import { NdrPoller } from './poller.js';
import { createEvalRouter } from './routes/eval.js';
import { createApiRouter } from './routes/api.js';
import { seedDemoIfEmpty } from './seed.js';

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const db = getDb();
const orchestrator = new AgentOrchestrator({ db });
const poller = new NdrPoller(db, orchestrator);

// Exact hackathon evaluation hooks (gated by ENABLE_EVAL_HOOKS; default false)
app.use('/api/eval', createEvalRouter(orchestrator));

// Ops Console, Customer Chat, Brand Config, Eval Harness & Webhook API
app.use('/api', createApiRouter(db, orchestrator, poller));

// Serve compiled React SPA in production
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Background scheduler: atomic single reminder on silence, then hands to Ops Desk
function startReminderLoop() {
  setInterval(() => {
    try {
      const dueReminders = db.getConversationsDueForReminder(config.reminderDelaySeconds);
      for (const c of dueReminders) {
        orchestrator.sendReminder(c.id);
      }
      const dueHandoffs = db.getConversationsDueForOpsHandoff(config.opsHandoffDelaySeconds);
      for (const c of dueHandoffs) {
        orchestrator.handoffToOps(c.id, 'No reply after 1 automated reminder');
      }
    } catch (err: any) {
      console.error('[reminder-loop]', err?.message || err);
    }
  }, 15_000).unref();
}

// Overlap-safe, resumable, fully paginated background TMS poller
function startTmsPoller() {
  if (!config.enableTmsPoller || !config.tmsApiKey) return;
  const tick = async () => {
    const res = await poller.runCycle({ apiKey: config.tmsApiKey, perPage: 50, maxPages: 50 });
    if (res.error) {
      console.error(`[tms-poller] paused at page ${res.lastPage}: ${res.error}`);
    } else if (!res.skippedOverlap && res.newConversations > 0) {
      console.log(`[tms-poller] ingested ${res.newConversations} new NDR(s) across ${res.pagesFetched} page(s)`);
    }
  };
  setInterval(tick, config.tmsPollIntervalSeconds * 1000).unref();
}

async function bootstrap() {
  await seedDemoIfEmpty(db, orchestrator);
  startReminderLoop();
  startTmsPoller();

  app.listen(config.port, '0.0.0.0', () => {
    console.log(`Dellivery NDR Rescue server listening on http://localhost:${config.port}`);
    console.log(`Eval hooks (${config.enableEvalHooks ? 'ENABLED' : 'DISABLED'}): POST /api/eval/conversations`);
    console.log(`Ops Auth (${config.requireOpsAuth ? 'STRICT RBAC' : 'DEMO MODE — masked PII'})`);
  });
}

bootstrap();
