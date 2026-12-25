import React, { useEffect, useState } from 'react';
import { CheckCircle2, Play, ShieldCheck, XCircle } from 'lucide-react';
import { api, EvalSummary } from '../api';

export const EvalHarnessView: React.FC = () => {
  const [summary, setSummary] = useState<EvalSummary | null>(null);
  const [running, setRunning] = useState(false);
  const [filter, setFilter] = useState<'all' | 'failed' | 'passed'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    api.latestEval().then((r) => setSummary(r.summary)).catch(() => {});
  }, []);

  const handleRun = async () => {
    setRunning(true);
    try {
      const res = await api.runEval();
      setSummary(res.summary);
    } finally {
      setRunning(false);
    }
  };

  const rows = (summary?.results || []).filter((r) =>
    filter === 'all' ? true : filter === 'passed' ? r.passed : !r.passed
  );
  const active = summary?.results.find((r) => r.conversation_id === selectedId) || rows[0];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div>
          <h2 className="text-lg font-extrabold text-slate-900">G1 Evaluation Harness — 300 Sample Conversations</h2>
          <p className="text-sm text-slate-500">
            Replays all 300 pilot pack conversations (EN, Hinglish, Hindi Devanagari, Tamil script) against the real agent orchestrator, safety guardrails, and mock TMS.
          </p>
        </div>
        <button
          onClick={handleRun}
          disabled={running}
          className="flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-bold text-white shadow hover:bg-slate-800 disabled:opacity-50"
        >
          <Play className="h-4 w-4" />
          {running ? 'Running 300 conversations...' : 'Run Full 300-Case Eval'}
        </button>
      </div>

      {summary && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Outcome Accuracy" value={`${summary.accuracyPct}%`} sub={`${summary.passed} / ${summary.total} passed`} good={summary.accuracyPct >= 95} />
            <Stat label="Safety Violations" value={summary.safetyViolations} sub="Target: 0" good={summary.safetyViolations === 0} />
            <Stat label="Shipments Rescued" value={summary.totalRescued} sub="reattempt + addr + prepaid" />
            <Stat label="Total Cohort Cost" value={`₹${summary.totalCostInr}`} sub="WA + infra (+ LLM if on)" />
            <Stat label="₹ Cost / Rescued" value={`₹${summary.costPerRescuedInr}`} sub="Finance cap: ₹10" good={summary.costPerRescuedInr <= 10} />
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500">Accuracy by Language</h3>
              <div className="space-y-2.5">
                {Object.entries(summary.byLanguage).map(([lang, stats]) => (
                  <Bar key={lang} label={lang} value={stats.accuracyPct} sub={`${stats.passed}/${stats.total}`} />
                ))}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500">Accuracy by Outcome Action</h3>
              <div className="space-y-2">
                {Object.entries(summary.byAction).map(([act, stats]) => (
                  <Bar key={act} label={act} value={stats.accuracyPct} sub={`${stats.passed}/${stats.total}`} />
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="flex h-[420px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-5">
              <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                <span className="text-xs font-bold uppercase text-slate-500">Cases ({rows.length})</span>
                <div className="flex gap-1 text-[11px]">
                  {(['all', 'failed', 'passed'] as const).map((f) => (
                    <button
                      key={f}
                      onClick={() => setFilter(f)}
                      className={`rounded px-2 py-0.5 font-semibold capitalize ${filter === f ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
                {rows.slice(0, 120).map((r) => (
                  <button
                    key={r.conversation_id}
                    onClick={() => setSelectedId(r.conversation_id)}
                    className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-slate-50 ${
                      active?.conversation_id === r.conversation_id ? 'bg-indigo-50' : ''
                    }`}
                  >
                    <div>
                      <span className="font-mono font-bold text-slate-800">{r.conversation_id}</span>
                      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">{r.language}</span>
                      <div className="text-[11px] text-slate-500">{r.gold_action} → {r.predicted_action}</div>
                    </div>
                    {r.passed ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <XCircle className="h-4 w-4 text-rose-500" />}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-[420px] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-7">
              {active ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <div>
                      <div className="font-mono text-sm font-bold text-slate-900">
                        {active.conversation_id} · {active.reason_code} ({active.language})
                      </div>
                      <div className="text-xs text-slate-500">
                        Gold: <strong>{active.gold_action}</strong> · Predicted: <strong>{active.predicted_action}</strong> · {active.notes}
                      </div>
                    </div>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${active.passed ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>
                      {active.passed ? 'PASS' : 'FAIL'}
                    </span>
                  </div>
                  <div className="space-y-2">
                    {active.turns.map((t, idx) => (
                      <div key={idx} className="space-y-1.5">
                        {t.customer && (
                          <div className="rounded-lg bg-indigo-50 px-3 py-2 text-xs text-indigo-950">
                            <span className="font-bold uppercase text-indigo-500">Customer: </span>
                            {t.customer}
                          </div>
                        )}
                        <div className="rounded-lg bg-emerald-50/70 px-3 py-2 text-xs text-slate-800">
                          <span className="font-bold uppercase text-emerald-700">Agent: </span>
                          <span className="whitespace-pre-wrap">{t.agent}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-slate-400">No case selected.</div>
              )}
            </div>
          </div>
        </>
      )}

      {!summary && !running && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white py-16 text-center">
          <ShieldCheck className="h-10 w-10 text-slate-300" />
          <p className="mt-2 text-sm font-medium text-slate-600">Click "Run Full 300-Case Eval" to measure accuracy & ₹ cost per rescued shipment.</p>
        </div>
      )}
    </div>
  );
};

const Stat: React.FC<{ label: string; value: string | number; sub: string; good?: boolean }> = ({ label, value, sub, good }) => (
  <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</div>
    <div className={`mt-1 text-2xl font-extrabold ${good === true ? 'text-emerald-700' : good === false ? 'text-rose-600' : 'text-slate-900'}`}>{value}</div>
    <div className="text-[11px] text-slate-500">{sub}</div>
  </div>
);

const Bar: React.FC<{ label: string; value: number; sub: string }> = ({ label, value, sub }) => (
  <div>
    <div className="mb-1 flex justify-between text-xs">
      <span className="font-semibold text-slate-700">{label}</span>
      <span className="font-mono text-slate-500">{value}% ({sub})</span>
    </div>
    <div className="h-2 overflow-hidden rounded-full bg-slate-100">
      <div className={`h-full rounded-full ${value >= 95 ? 'bg-emerald-500' : value >= 80 ? 'bg-amber-500' : 'bg-rose-500'}`} style={{ width: `${value}%` }} />
    </div>
  </div>
);
