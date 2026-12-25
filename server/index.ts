import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { config } from './config.js';
import { getDb } from './db.js';
import { AgentOrchestrator } from './agent.js';
import { createEvalRouter } from './routes/eval.js';
import { createApiRouter } from './routes/api.js';
import { seedDemoIfEmpty } from './seed.js';
import { TmsClient } from './tmsClient.js';

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const db = getDb();
const orchestrator = new AgentOrchestrator({ db });

// Exact hackathon evaluation hooks (gated by ENABLE_EVAL_HOOKS)
app.use('/api/eval', createEvalRouter(orchestrator));

// Ops Console, Customer Chat, Brand Config, Eval Harness & Webhook API
app.use('/api', createApiRouter(db, orchestrator));

// Serve compiled React SPA in production
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Background scheduler: sends exactly 1 reminder on silence, then hands to Ops Desk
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

// Optional background TMS poller (webhook drops fallback)
function startTmsPoller() {
  if (!config.enableTmsPoller || !config.tmsApiKey) return;
  const tms = new TmsClient({ apiKey: config.tmsApiKey, db });
  setInterval(async () => {
    try {
      const page = await tms.listNdrPage({ status: 'open', page: 1, perPage: 25 });
      for (const ndr of page.data) {
        if (!db.getLatestConversationByAwb(ndr.awb)) {
          await orchestrator.startConversation({ awb: ndr.awb, tmsApiKey: config.tmsApiKey, source: 'live', fallbackNdr: ndr });
        }
      }
    } catch (err: any) {
      console.error('[tms-poller]', err?.message || err);
    }
  }, config.tmsPollIntervalSeconds * 1000).unref();
}

async function bootstrap() {
  await seedDemoIfEmpty(db, orchestrator);
  startReminderLoop();
  startTmsPoller();

  app.listen(config.port, '0.0.0.0', () => {
    console.log(`Dellivery NDR Rescue server listening on http://localhost:${config.port}`);
    console.log(`Eval hooks (${config.enableEvalHooks ? 'ENABLED' : 'DISABLED'}): POST /api/eval/conversations`);
  });
}

bootstrap();
