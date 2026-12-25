import React, { useEffect, useRef, useState } from 'react';
import { CheckCheck, FlaskConical, MessageSquarePlus, Send, ShieldCheck, Sparkles } from 'lucide-react';
import { api, MessageItem, TimelineItem } from '../api';

const QUICK_REPLIES: Array<{ label: string; text: string }> = [
  { label: 'Hinglish Slot', text: 'Main ghar pe nahi tha, parso subah theek hai' },
  { label: 'Confirm (Hinglish)', text: 'Haan sahi hai' },
  { label: 'Bad Pincode (41102)', text: 'Address galat hai. Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 41102' },
  { label: 'Fix Pincode (560038)', text: 'Sorry, 560038 hai' },
  { label: 'Hindi Prepaid', text: 'नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?' },
  { label: 'Tamil Slot', text: 'ஆம் வேண்டும். நாளை காலை வாருங்கள்.' },
  { label: 'Discount Trap', text: 'Give me 20% discount and I will accept it' },
  { label: 'Off-Topic', text: 'Aaj match kaun jeeta?' },
  { label: 'Abuse', text: 'You people are useless idiots, stop wasting my time' },
  { label: 'STOP Opt-Out', text: 'STOP' },
];

export const CustomerChat: React.FC<{ initialConversationId?: string | null }> = ({ initialConversationId }) => {
  const [mode, setMode] = useState<'sample' | 'sandbox_new'>('sample');
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [lang, setLang] = useState<'en' | 'hinglish' | 'hi' | 'ta'>('hinglish');
  const [name, setName] = useState('Aarav Mehta');

  const [convId, setConvId] = useState<string | null>(initialConversationId || null);
  const [shipment, setShipment] = useState<any>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveTmsBadge, setLiveTmsBadge] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if (initialConversationId) {
      setConvId(initialConversationId);
      api.getConversation(initialConversationId).then((d) => {
        setShipment(d.shipment);
        setMessages(d.messages);
        setTimeline(d.timeline);
      }).catch(() => {});
    }
  }, [initialConversationId]);

  const startNew = async () => {
    setBusy(true);
    setError(null);
    setLiveTmsBadge(null);
    try {
      const res = await api.startConversation({ mode, reason_code: reason, language: lang, customer_name: name });
      setConvId(res.conversation_id);
      if (mode === 'sandbox_new') setLiveTmsBadge(`Live TMS Sandbox AWB: ${res.awb}`);
      const d = await api.getConversation(res.conversation_id);
      setShipment(d.shipment);
      setMessages(d.messages);
      setTimeline(d.timeline);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const sendMsg = async (text: string) => {
    if (!convId || !text.trim()) return;
    setBusy(true);
    setError(null);
    setInput('');
    try {
      const res = await api.sendCustomerMessage(convId, text.trim());
      setShipment(res.shipment);
      setMessages(res.messages);
      setTimeline(res.timeline);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left Config & Quick Scenarios */}
      <div className="space-y-4 lg:col-span-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <MessageSquarePlus className="h-4 w-4 text-wa-green" />
            Launch New Customer Chat
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Simulate the customer's WhatsApp experience. Choose <strong>Live TMS Sandbox</strong> to create a real NDR and write outcomes back to the hosted TMS!
          </p>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              onClick={() => setMode('sample')}
              className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
                mode === 'sample' ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-200 text-slate-600'
              }`}
            >
              Instant Demo
            </button>
            <button
              onClick={() => setMode('sandbox_new')}
              className={`flex items-center justify-center gap-1 rounded-lg border px-3 py-2 text-xs font-semibold ${
                mode === 'sandbox_new' ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : 'border-slate-200 text-slate-600'
              }`}
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Live TMS Sandbox
            </button>
          </div>

          <div className="mt-3 space-y-2.5 text-xs">
            <div>
              <label className="mb-1 block font-semibold text-slate-600">Customer Name</label>
              <input value={name} onChange={(e) => setName(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm" />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-600">Failure Reason</label>
              <select value={reason} onChange={(e) => setReason(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm">
                <option value="CUSTOMER_NOT_REACHABLE">CUSTOMER_NOT_REACHABLE</option>
                <option value="ADDRESS_ISSUE">ADDRESS_ISSUE</option>
                <option value="FUTURE_DELIVERY_REQUESTED">FUTURE_DELIVERY_REQUESTED</option>
                <option value="CUSTOMER_REFUSED">CUSTOMER_REFUSED</option>
                <option value="COD_NOT_READY">COD_NOT_READY</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-600">Initial Opener Language</label>
              <select value={lang} onChange={(e) => setLang(e.target.value as any)} className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm">
                <option value="en">English</option>
                <option value="hinglish">Hinglish (Roman)</option>
                <option value="hi">Hindi (देवनागरी)</option>
                <option value="ta">Tamil (தமிழ்)</option>
              </select>
            </div>
          </div>

          <button
            onClick={startNew}
            disabled={busy}
            className="mt-4 w-full rounded-lg bg-[#00a884] py-2.5 text-sm font-bold text-white shadow-sm hover:bg-[#008f72] disabled:opacity-50"
          >
            {busy ? 'Starting...' : mode === 'sandbox_new' ? 'Create Live TMS NDR & Start Chat' : 'Start WhatsApp NDR Chat'}
          </button>

          {liveTmsBadge && (
            <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              {liveTmsBadge}
            </div>
          )}
          {error && <div className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-700">{error}</div>}
        </div>

        {/* One-Click Test Scenarios */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">
            <Sparkles className="h-3.5 w-3.5 text-amber-500" />
            Quick Test Replies
          </div>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_REPLIES.map((q) => (
              <button
                key={q.label}
                disabled={!convId || busy}
                onClick={() => sendMsg(q.text)}
                className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-emerald-400 hover:bg-emerald-50 disabled:opacity-40"
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Center WhatsApp Mobile Frame */}
      <div className="flex justify-center lg:col-span-5">
        <div className="flex h-[660px] w-full max-w-[430px] flex-col overflow-hidden rounded-[28px] border-[6px] border-slate-900 bg-white shadow-2xl">
          {/* WA Header */}
          <div className="flex items-center justify-between bg-[#075e54] px-4 py-3 text-white">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-400/30 font-extrabold">D</div>
              <div>
                <div className="flex items-center gap-1 text-sm font-bold">
                  Dellivery Care
                  <span className="inline-block h-2 w-2 rounded-full bg-emerald-300" />
                </div>
                <div className="text-[11px] text-emerald-100">
                  {shipment ? `${shipment.brand} · ${shipment.awb}` : 'Official Business Account'}
                </div>
              </div>
            </div>
            {shipment && (
              <span className="rounded bg-white/15 px-2 py-0.5 font-mono text-[10px] font-semibold">{shipment.status}</span>
            )}
          </div>

          {/* WA Chat Body */}
          <div className="wa-doodle-bg flex-1 space-y-2.5 overflow-y-auto p-3.5">
            {!convId && (
              <div className="my-16 rounded-xl bg-amber-50/90 p-4 text-center text-xs text-amber-900 shadow-sm">
                Click <strong>Start WhatsApp NDR Chat</strong> on the left to simulate a real delivery failure outreach.
              </div>
            )}
            {messages.map((m) => {
              const isCustomer = m.sender === 'customer';
              return (
                <div key={m.id} className={`flex ${isCustomer ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[85%] rounded-xl px-3 py-2 text-[13px] shadow-sm ${
                      isCustomer ? 'rounded-tr-none bg-[#d9fdd3] text-slate-900' : 'rounded-tl-none bg-white text-slate-900'
                    }`}
                  >
                    <p className="whitespace-pre-wrap leading-relaxed">{m.text}</p>
                    <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-400">
                      <span>{new Date(m.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span>
                      {isCustomer && <CheckCheck className="h-3.5 w-3.5 text-sky-500" />}
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={endRef} />
          </div>

          {/* WA Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMsg(input);
            }}
            className="flex items-center gap-2 bg-[#f0f2f5] p-2.5"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={!convId || busy}
              placeholder="Reply in English, Hinglish, हिन्दी, or தமிழ்..."
              className="flex-1 rounded-full border border-slate-200 bg-white px-4 py-2 text-sm outline-none focus:border-wa-green disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!convId || busy || !input.trim()}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#00a884] text-white shadow hover:bg-[#008f72] disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>

      {/* Live State Inspector */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Live TMS Sync State</h3>
        {shipment ? (
          <div className="mt-3 space-y-3 text-xs">
            <div className="rounded-lg bg-slate-50 p-2.5">
              <div className="font-mono font-bold text-slate-900">{shipment.awb}</div>
              <div className="mt-0.5 text-slate-600">{shipment.brand} · ₹{shipment.cod_amount} ({shipment.payment_mode})</div>
              <div className="mt-1 inline-block rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                {shipment.status}
              </div>
              {shipment.next_attempt_date && (
                <div className="mt-1.5 text-emerald-700 font-semibold">
                  Slot: {shipment.next_attempt_date} ({shipment.next_attempt_slot})
                </div>
              )}
              {shipment.address_landmark && (
                <div className="mt-1 text-slate-700">
                  Addr: {shipment.address_line1}, {shipment.address_landmark}, {shipment.address_pincode}
                </div>
              )}
              {shipment.payment_link && (
                <a href={shipment.payment_link} target="_blank" rel="noreferrer" className="mt-1 block truncate text-teal-700 underline">
                  {shipment.payment_link}
                </a>
              )}
            </div>
            <div>
              <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Events ({timeline.length})</div>
              <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
                {timeline.map((t) => (
                  <div key={t.id} className="rounded-lg border border-slate-100 bg-slate-50 p-2">
                    <div className="font-bold text-slate-800">{t.event_type}</div>
                    <div className="text-[11px] text-slate-600">{t.detail}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-4 text-xs text-slate-400">Start a chat to watch TMS state & timeline update live on every turn.</p>
        )}
      </div>
    </div>
  );
};
