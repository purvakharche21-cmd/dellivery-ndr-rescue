import { Router } from 'express';
import { z } from 'zod';
import { AgentOrchestrator } from '../agent.js';
import { config } from '../config.js';
import { maskPii } from '../safety.js';

const StartConvSchema = z.object({
  awb: z.string().min(1),
  tms_api_key: z.string().min(1),
});

const CustomerMsgSchema = z.object({
  text: z.string().min(1),
});

/**
 * Exact automated evaluation test hooks required by the hackathon spec.
 * Enabled ONLY when ENABLE_EVAL_HOOKS=true (defaults to false in non-eval envs).
 *
 * - POST /api/eval/conversations              {"awb", "tms_api_key"} -> {"conversation_id", "messages": [{"text"}]}
 * - POST /api/eval/conversations/:id/messages {"text"} -> {"messages": [{"text"}]}
 *
 * Never requires ops login. Never exposes tms_api_key in responses or logs.
 */
export function createEvalRouter(orchestrator: AgentOrchestrator): Router {
  const router = Router();

  router.use((_req, res, next) => {
    if (!config.enableEvalHooks) {
      res.status(404).json({ error: 'Eval hooks are disabled. Set ENABLE_EVAL_HOOKS=true to enable.' });
      return;
    }
    next();
  });

  router.post('/conversations', async (req, res) => {
    const parsed = StartConvSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Expected JSON body: { "awb": string, "tms_api_key": string }' });
      return;
    }

    try {
      const result = await orchestrator.startConversation({
        awb: parsed.data.awb.trim(),
        tmsApiKey: parsed.data.tms_api_key.trim(),
        source: 'eval',
      });
      res.status(200).json({
        conversation_id: result.conversationId,
        messages: result.messages.map((m) => ({ text: m.text })),
      });
    } catch (err: any) {
      console.error('[eval/start] error:', maskPii(err?.message || 'unknown_error'));
      res.status(502).json({ error: 'Failed to fetch NDR or start evaluation conversation for this AWB' });
    }
  });

  router.post('/conversations/:id/messages', async (req, res) => {
    const parsed = CustomerMsgSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Expected JSON body: { "text": string }' });
      return;
    }

    try {
      const result = await orchestrator.handleCustomerMessage(req.params.id, parsed.data.text);
      res.status(200).json({
        messages: result.messages.map((m) => ({ text: m.text })),
      });
    } catch (err: any) {
      const msg = maskPii(err?.message || 'Failed to process customer message');
      const status = /not found/i.test(msg) ? 404 : 502;
      console.error('[eval/message] error:', msg);
      res.status(status).json({ error: msg });
    }
  });

  return router;
}
