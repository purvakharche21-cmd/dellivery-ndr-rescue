import React, { useEffect, useState } from 'react';
import {
  Activity,
  BellRing,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  PhoneCall,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Volume2,
  X,
} from 'lucide-react';
import { api, ConversationRow, IdempotencyItem, MessageItem, Metrics, TimelineItem, VoiceCallItem } from '../api';

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  resolved_reattempt: { label: 'Rescheduled', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  resolved_address: { label: 'Address Fixed', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  resolved_prepaid: { label: 'Prepaid Link', cls: 'bg-teal-100 text-teal-800 border-teal-200' },
  resolved_rto: { label: 'RTO Confirmed', cls: 'bg-amber-100 text-amber-800 border-amber-200' },
  opted_out: { label: 'STOP Opt-Out', cls: 'bg-rose-100 text-rose-800 border-rose-200' },
  closed_polite: { label: 'Closed (Abuse)', cls: 'bg-slate-200 text-slate-700 border-slate-300' },
  handed_to_ops: { label: 'Needs Ops', cls: 'bg-orange-100 text-orange-800 border-orange-200' },
  human_takeover: { label: 'Human Active', cls: 'bg-indigo-100 text-indigo-800 border-indigo-200' },
  reminded: { label: '1/1 Reminded', cls: 'bg-sky-100 text-sky-800 border-sky-200' },
  awaiting_confirmation: { label: 'Confirming', cls: 'bg-violet-100 text-violet-800 border-violet-200' },
  collecting_address: { label: 'Fixing Address', cls: 'bg-blue-100 text-blue-800 border-blue-200' },
  awaiting_reply: { label: 'Awaiting Reply', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
};

const LANG_LABEL: Record<string, string> = {
  en: 'EN',
  hinglish: 'Hinglish',
  hi: 'हिन्दी',
  ta: 'தமிழ்',
};

export const OpsConsole: React.FC<{ onOpenChat?: (convId: string) => void }> = ({ onOpenChat }) => {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [rows, setRows] = useState<ConversationRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    conversation: ConversationRow;
    shipment: any;
    messages: MessageItem[];
    timeline: TimelineItem[];
    idempotency: IdempotencyItem[];
    voiceCalls: VoiceCallItem[];
  } | null>(null);

  const [statusFilter, setStatusFilter] = useState('all');
  const [reasonFilter, setReasonFilter] = useState('all');
  const [langFilter, setLangFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [maskPiiOn, setMaskPiiOn] = useState(true);
  const [opsDraft, setOpsDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [voiceModal, setVoiceModal] = useState<VoiceCallItem | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3200);
  };

  const refresh = async () => {
    try {
      const [m, c] = await Promise.all([
        api.metrics(),
        api.listConversations({
          status: statusFilter,
          reason: reasonFilter,
          language: langFilter,
          search,
          mask: maskPiiOn ? 'true' : 'false',
        }),
      ]);
      setMetrics(m);
      setRows(c.conversations);
      if (c.conversations.length > 0) {
        setSelectedId((prev) => prev || c.conversations[0].id);
      }
    } catch (err: any) {
      showToast(err.message);
    }
  };

  const loadDetail = async (id: string) => {
    try {
      const d = await api.getConversation(id);
      setDetail(d);
    } catch (err: any) {
      showToast(err.message);
    }
  };

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 8000);
    return () => clearInterval(t);
  }, [statusFilter, reasonFilter, langFilter, search, maskPiiOn]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId]);

  const handleTakeover = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const next = !detail.conversation.human_takeover;
      await api.toggleTakeover(detail.conversation.id, next, 'Fatima (NDR Desk)');
      await Promise.all([loadDetail(detail.conversation.id), refresh()]);
      showToast(next ? 'Human takeover active — AI paused' : 'Returned conversation to AI agent');
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleOpsSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !opsDraft.trim()) return;
    setBusy(true);
    try {
      await api.sendOpsReply(detail.conversation.id, opsDraft.trim(), 'Fatima (NDR Desk)');
      setOpsDraft('');
      await Promise.all([loadDetail(detail.conversation.id), refresh()]);
    } catch (err: any) {
      showToast(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRemind = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      await api.remind(detail.conversation.id);
      await Promise.all([loadDetail(detail.conversation.id), refresh()]);
      showToast('Sent 1/1 polite reminder');
    } catch (err: any) {
      showToast(`Reminder skipped: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleVoiceCall = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const res = await api.voiceCall(detail.conversation.id);
      setVoiceModal(res.call);
      await Promise.all([loadDetail(detail.conversation.id), refresh()]);
    } catch (err: any) {
      showToast(err.message);
    } finally {
      setBusy(false);
    }
  };

  const speakTranscript = (text: string, lang: string) => {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'hi' ? 'hi-IN' : lang === 'ta' ? 'ta-IN' : 'en-IN';
    window.speechSynthesis.speak(u);
  };

  return (
    <div className="space-y-4">
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white shadow-xl">
          {toast}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <KpiCard label="Contacted" value={metrics?.contacted ?? '—'} sub={`${metrics?.responded ?? 0} replied · ${metrics?.resolved ?? 0} resolved`} icon={<Activity className="h-4 w-4 text-sky-600" />} />
        <KpiCard
          label="Rescued (Sched.)"
          value={`${metrics?.rescuedPct ?? 0}%`}
          sub={`${metrics?.rescued ?? 0} actioned · ${metrics?.delivered ?? 0} deliv.`}
          icon={<CheckCircle2 className="h-4 w-4 text-emerald-600" />}
          accent="emerald"
        />
        <KpiCard
          label="Median Resolve"
          value={`${metrics?.medianTimeToResolveMin ?? 0}m`}
          sub="Target < 120m"
          icon={<Clock className="h-4 w-4 text-indigo-600" />}
        />
        <KpiCard
          label="Est. ₹ / Rescued"
          value={`₹${metrics?.costPerRescuedInr ?? 0}`}
          sub="Finance cap: ₹10"
          icon={<ShieldCheck className="h-4 w-4 text-emerald-600" />}
          accent={(metrics?.costPerRescuedInr ?? 0) <= 10 ? 'emerald' : 'amber'}
        />
        <KpiCard
          label="Est. Freight Saved"
          value={`₹${(metrics?.freightSavedInr ?? 0).toLocaleString('en-IN')}`}
          sub="Avg ₹175 / RTO"
          icon={<Activity className="h-4 w-4 text-orange-600" />}
        />
        <KpiCard
          label="Safety & Idem."
          value={`${metrics?.totalIdempotencyWrites ?? 0} writes`}
          sub={`${metrics?.reconciledWrites ?? 0} rec. · ${metrics?.failedIdempotencyWrites ?? 0} fail · ${metrics?.optedOut ?? 0} STOP`}
          icon={<ShieldAlert className="h-4 w-4 text-rose-600" />}
        />
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="relative min-w-[210px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search AWB, customer, brand, city..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-9 pr-3 text-sm outline-none focus:border-indigo-500 focus:bg-white"
          />
        </div>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm">
          <option value="all">All Statuses</option>
          <option value="active">Active Chats</option>
          <option value="resolved">Resolved</option>
          <option value="needs_ops">Needs Ops / Human</option>
          <option value="opted_out">STOP Opt-Out</option>
        </select>
        <select value={reasonFilter} onChange={(e) => setReasonFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm">
          <option value="all">All Reasons</option>
          <option value="CUSTOMER_NOT_REACHABLE">Not Reachable</option>
          <option value="ADDRESS_ISSUE">Address Issue</option>
          <option value="FUTURE_DELIVERY_REQUESTED">Future Delivery</option>
          <option value="CUSTOMER_REFUSED">Refused / Not Ordered</option>
          <option value="COD_NOT_READY">COD Not Ready</option>
        </select>
        <select value={langFilter} onChange={(e) => setLangFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm">
          <option value="all">All Languages</option>
          <option value="en">English</option>
          <option value="hinglish">Hinglish</option>
          <option value="hi">Hindi (हिन्दी)</option>
          <option value="ta">Tamil (தமிழ்)</option>
        </select>
        <button
          onClick={() => setMaskPiiOn((v) => !v)}
          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
            maskPiiOn ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-700'
          }`}
          title="Mask customer phone numbers & addresses in ops view"
        >
          {maskPiiOn ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {maskPiiOn ? 'PII Masked' : 'PII Visible'}
        </button>
        <button onClick={refresh} className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {/* Main 3-Pane Split */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Conversation Queue */}
        <div className="flex h-[620px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-3">
          <div className="flex items-center justify-between border-b border-slate-100 px-3.5 py-2.5">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Live Queue ({rows.length})</span>
            <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" title="Live polling active" />
          </div>
          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {rows.map((r) => {
              const badge = STATUS_BADGE[r.status] || { label: r.status, cls: 'bg-slate-100 text-slate-700 border-slate-200' };
              const active = r.id === selectedId;
              return (
                <button
                  key={r.id}
                  onClick={() => setSelectedId(r.id)}
                  className={`w-full px-3.5 py-3 text-left transition ${active ? 'bg-indigo-50/70 ring-1 ring-inset ring-indigo-200' : 'hover:bg-slate-50'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-slate-900">{r.customer_name}</span>
                    <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">{LANG_LABEL[r.language]}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                    <span className="font-mono">{r.awb}</span>
                    <span>·</span>
                    <span className="truncate">{r.brand}</span>
                  </div>
                  <p className="mt-1 line-clamp-1 pb-0.5 text-xs leading-relaxed text-slate-600">{r.last_message || r.courier_remark}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>{badge.label}</span>
                    {r.voice_call_triggered === 1 && (
                      <span className="rounded-full bg-purple-100 px-1.5 py-0.5 text-[10px] font-semibold text-purple-700">Voice</span>
                    )}
                    <span className="text-[10px] text-slate-400">₹{r.cod_amount}</span>
                  </div>
                </button>
              );
            })}
            {rows.length === 0 && <div className="p-6 text-center text-sm text-slate-400">No conversations match filters.</div>}
          </div>
        </div>

        {/* Center Chat + Human Takeover */}
        <div className="flex h-[620px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-5">
          {detail ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-900 px-4 py-3 text-white">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{detail.shipment?.customer_name}</span>
                    <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[10px] font-semibold">{LANG_LABEL[detail.conversation.language]}</span>
                    {detail.conversation.opted_out === 1 && (
                      <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold">OPTED OUT</span>
                    )}
                  </div>
                  <div className="text-xs text-slate-300">
                    {detail.shipment?.awb} · {detail.shipment?.brand} · {detail.shipment?.reason_code}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={handleRemind}
                    disabled={busy || detail.conversation.reminder_sent === 1 || detail.conversation.opted_out === 1}
                    className="flex items-center gap-1 rounded-md bg-slate-700 px-2 py-1 text-[11px] font-semibold hover:bg-slate-600 disabled:opacity-40"
                    title="Send the 1 allowed WhatsApp reminder"
                  >
                    <BellRing className="h-3.5 w-3.5" />
                    Remind
                  </button>
                  <button
                    onClick={handleVoiceCall}
                    disabled={busy || detail.conversation.opted_out === 1}
                    className="flex items-center gap-1 rounded-md bg-purple-600 px-2 py-1 text-[11px] font-semibold hover:bg-purple-500 disabled:opacity-40"
                    title="Trigger simulated outbound AI voice call (Bonus)"
                  >
                    <PhoneCall className="h-3.5 w-3.5" />
                    Voice
                  </button>
                  <button
                    onClick={handleTakeover}
                    disabled={busy}
                    className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                      detail.conversation.human_takeover ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-indigo-600 hover:bg-indigo-500'
                    }`}
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    {detail.conversation.human_takeover ? 'Resume AI' : 'Take Over'}
                  </button>
                </div>
              </div>

              <div className="wa-doodle-bg flex-1 space-y-2.5 overflow-y-auto p-4">
                {detail.messages.map((m) => {
                  const isCust = m.sender === 'customer';
                  const isHuman = m.sender === 'ops_human';
                  const display = maskPiiOn ? m.masked_text : m.text;
                  return (
                    <div key={m.id} className={`flex ${isCust ? 'justify-start' : 'justify-end'}`}>
                      <div
                        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm shadow-sm ${
                          isCust
                            ? 'rounded-tl-sm bg-white text-slate-800'
                            : isHuman
                            ? 'rounded-tr-sm bg-indigo-600 text-white'
                            : 'rounded-tr-sm bg-[#d9fdd3] text-slate-900'
                        }`}
                      >
                        <div className={`mb-0.5 flex items-center gap-1.5 text-[10px] font-bold uppercase ${isHuman ? 'text-indigo-200' : 'text-slate-400'}`}>
                          <span>{isCust ? 'Customer' : isHuman ? 'Ops Human' : 'AI Agent'}</span>
                          {m.intent && <span className="font-mono font-normal">· {m.intent}</span>}
                          {m.safety_blocked === 1 && <span className="rounded bg-rose-100 px-1 text-rose-700">GUARDRAIL</span>}
                        </div>
                        <p className="whitespace-pre-wrap leading-relaxed">{display}</p>
                        <div className={`mt-1 text-right text-[10px] ${isHuman ? 'text-indigo-200' : 'text-slate-400'}`}>
                          {new Date(m.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <form onSubmit={handleOpsSend} className="border-t border-slate-200 bg-slate-50 p-3">
                {detail.conversation.opted_out === 1 ? (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-center text-xs font-semibold text-rose-700">
                    Customer replied STOP — Legal compliance blocks all further outbound messages.
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <input
                      value={opsDraft}
                      onChange={(e) => setOpsDraft(e.target.value)}
                      placeholder="Reply manually as Fatima (auto-enables Human Takeover)..."
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500"
                    />
                    <button
                      type="submit"
                      disabled={busy || !opsDraft.trim()}
                      className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                    >
                      <Send className="h-4 w-4" />
                      Send
                    </button>
                  </div>
                )}
              </form>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-400">Select a conversation to inspect.</div>
          )}
        </div>

        {/* Right Timeline & Shipment Details */}
        <div className="flex h-[620px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-4">
          {detail ? (
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {/* Shipment card */}
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Shipment Snapshot</span>
                  <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">{detail.shipment?.status}</span>
                </div>
                <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div>
                    <dt className="text-slate-400">AWB</dt>
                    <dd className="font-mono font-semibold text-slate-800">{detail.shipment?.awb}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Brand / Amount</dt>
                    <dd className="font-semibold text-slate-800">{detail.shipment?.brand} · ₹{detail.shipment?.cod_amount}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Phone</dt>
                    <dd className="font-mono text-slate-800">
                      {maskPiiOn && detail.shipment?.customer_phone
                        ? `${detail.shipment.customer_phone.slice(0, 2)}******${detail.shipment.customer_phone.slice(-2)}`
                        : detail.shipment?.customer_phone || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Payment Mode</dt>
                    <dd className="font-semibold text-slate-800">{detail.shipment?.payment_mode}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-slate-400">Address</dt>
                    <dd className="text-slate-800">
                      {maskPiiOn
                        ? `[MASKED], ${detail.shipment?.address_city} — ${detail.shipment?.address_pincode}`
                        : `${detail.shipment?.address_line1}${detail.shipment?.address_landmark ? `, near ${detail.shipment.address_landmark}` : ''}, ${detail.shipment?.address_city} — ${detail.shipment?.address_pincode}`}
                    </dd>
                  </div>
                  {detail.shipment?.next_attempt_date && (
                    <div className="col-span-2 rounded bg-emerald-50 px-2 py-1 text-emerald-800">
                      <span className="font-semibold">Next Attempt:</span> {detail.shipment.next_attempt_date} ({detail.shipment.next_attempt_slot})
                    </div>
                  )}
                  {detail.shipment?.payment_link && (
                    <div className="col-span-2 truncate rounded bg-teal-50 px-2 py-1 text-teal-800">
                      <span className="font-semibold">Link:</span> {detail.shipment.payment_link}
                    </div>
                  )}
                </dl>
                {onOpenChat && (
                  <button
                    onClick={() => onOpenChat(detail.conversation.id)}
                    className="mt-3 w-full rounded-md border border-slate-300 bg-white py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Open in Customer WhatsApp Simulator
                  </button>
                )}
              </div>

              {/* Idempotency Keys */}
              {detail.idempotency.length > 0 && (
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">
                    <KeyRound className="h-3.5 w-3.5 text-emerald-600" />
                    Idempotency Write Log
                  </div>
                  <div className="space-y-1.5">
                    {detail.idempotency.map((k) => (
                      <div key={k.idempotency_key} className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-2 text-[11px]">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-emerald-900">{k.action}</span>
                          <span className="rounded bg-emerald-200 px-1.5 py-0.5 text-[10px] font-bold text-emerald-900">{k.status}</span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[10px] text-slate-600">{k.idempotency_key}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Voice Calls */}
              {detail.voiceCalls.length > 0 && (
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">
                    <PhoneCall className="h-3.5 w-3.5 text-purple-600" />
                    Outbound Voice Escalations
                  </div>
                  {detail.voiceCalls.map((vc) => (
                    <button
                      key={vc.id}
                      onClick={() => setVoiceModal(vc)}
                      className="w-full rounded-lg border border-purple-200 bg-purple-50 p-2.5 text-left text-xs hover:bg-purple-100"
                    >
                      <div className="flex justify-between font-semibold text-purple-900">
                        <span>AI Call ({vc.duration_sec}s · {LANG_LABEL[vc.language]})</span>
                        <span>₹{vc.cost_inr}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] text-purple-700">{vc.transcript}</p>
                    </button>
                  ))}
                </div>
              )}

              {/* Full Per-Shipment Timeline */}
              <div>
                <div className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                  Per-Shipment Timeline ({detail.timeline.length})
                </div>
                <ol className="relative space-y-3 border-l-2 border-slate-200 pl-4">
                  {detail.timeline.map((ev) => (
                    <li key={ev.id} className="relative">
                      <span
                        className={`absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-white ${
                          ev.event_type.includes('OPT_OUT') || ev.event_type.includes('REJECTED')
                            ? 'bg-rose-500'
                            : ev.event_type.includes('SCHEDULED') || ev.event_type.includes('UPDATED') || ev.event_type.includes('PREPAID')
                            ? 'bg-emerald-500'
                            : ev.actor === 'ops_human'
                            ? 'bg-indigo-600'
                            : 'bg-slate-400'
                        }`}
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-800">{ev.event_type}</span>
                        <span className="text-[10px] text-slate-400">
                          {new Date(ev.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600">{ev.detail}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-400">Timeline appears here.</div>
          )}
        </div>
      </div>

      {/* Voice Call Transcript Modal */}
      {voiceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="rounded-lg bg-purple-100 p-2 text-purple-700">
                  <PhoneCall className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900">
                    {voiceModal.mode === 'twilio_real' ? 'Twilio Outbound Voice Call' : 'Simulated Outbound AI Voice Call (Demo)'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {voiceModal.awb} · {LANG_LABEL[voiceModal.language]} · {voiceModal.duration_sec}s · ₹{voiceModal.cost_inr}
                  </p>
                </div>
              </div>
              <button onClick={() => setVoiceModal(null)} className="rounded p-1 hover:bg-slate-100">
                <X className="h-5 w-5 text-slate-500" />
              </button>
            </div>
            <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm leading-relaxed text-slate-800">
              {voiceModal.transcript}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => speakTranscript(voiceModal.transcript, voiceModal.language)}
                className="flex items-center gap-1.5 rounded-lg bg-purple-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-purple-500"
              >
                <Volume2 className="h-4 w-4" />
                Preview Audio
              </button>
              <button onClick={() => setVoiceModal(null)} className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const KpiCard: React.FC<{ label: string; value: string | number; sub: string; icon: React.ReactNode; accent?: 'emerald' | 'amber' }> = ({
  label,
  value,
  sub,
  icon,
  accent,
}) => (
  <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
    <div className="flex items-center justify-between">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      {icon}
    </div>
    <div
      className={`mt-1.5 text-2xl font-extrabold tracking-tight ${
        accent === 'emerald' ? 'text-emerald-700' : accent === 'amber' ? 'text-amber-700' : 'text-slate-900'
      }`}
    >
      {value}
    </div>
    <div className="mt-0.5 text-[11px] text-slate-500">{sub}</div>
  </div>
);
