import React, { useEffect, useState } from 'react';
import { BarChart3, Headphones, MessageCircle, Settings2, ShieldCheck, Truck } from 'lucide-react';
import { api } from './api';
import { OpsConsole } from './components/OpsConsole';
import { CustomerChat } from './components/CustomerChat';
import { EvalHarnessView } from './components/EvalHarnessView';
import { BrandConfigView } from './components/BrandConfigView';

type Tab = 'ops' | 'chat' | 'eval' | 'brands';

export function App() {
  const [tab, setTab] = useState<Tab>('ops');
  const [health, setHealth] = useState<any>(null);
  const [chatConvId, setChatConvId] = useState<string | null>(null);

  useEffect(() => {
    api.health().then(setHealth).catch(() => {});
  }, []);

  const openChatFor = (id: string) => {
    setChatConvId(id);
    setTab('chat');
  };

  return (
    <div className="min-h-screen bg-slate-100/80">
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 border-b border-slate-800 bg-slate-900 text-white shadow-sm">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 shadow">
              <Truck className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-base font-extrabold tracking-tight">Dellivery NDR Rescue</h1>
              <p className="text-[11px] text-slate-400">Multilingual WhatsApp Agent · Resilient TMS · Live Ops Console</p>
            </div>
          </div>

          <nav className="flex items-center gap-1 rounded-xl bg-slate-800 p-1">
            <NavBtn active={tab === 'ops'} onClick={() => setTab('ops')} icon={<Headphones className="h-4 w-4" />} label="Ops Console" />
            <NavBtn active={tab === 'chat'} onClick={() => setTab('chat')} icon={<MessageCircle className="h-4 w-4" />} label="WhatsApp Chat" />
            <NavBtn active={tab === 'eval'} onClick={() => setTab('eval')} icon={<BarChart3 className="h-4 w-4" />} label="Eval Harness (300)" />
            <NavBtn active={tab === 'brands'} onClick={() => setTab('brands')} icon={<Settings2 className="h-4 w-4" />} label="Brand Config" />
          </nav>

          <div className="hidden items-center gap-2 2xl:flex">
            <span className="flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
              <ShieldCheck className="h-3.5 w-3.5" />
              {health?.evalHooksEnabled ? 'Eval Hooks ON' : 'Eval Hooks OFF'}
            </span>
            <span className="rounded-full bg-slate-800 px-3 py-1 text-[11px] font-mono text-slate-300">
              NLU: {health?.llmFallback || 'hybrid'}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] px-4 py-5">
        {tab === 'ops' && <OpsConsole onOpenChat={openChatFor} />}
        {tab === 'chat' && <CustomerChat initialConversationId={chatConvId} />}
        {tab === 'eval' && <EvalHarnessView />}
        {tab === 'brands' && <BrandConfigView />}
      </main>
    </div>
  );
}

const NavBtn: React.FC<{ active: boolean; onClick: () => void; icon: React.ReactNode; label: string }> = ({
  active,
  onClick,
  icon,
  label,
}) => (
  <button
    onClick={onClick}
    className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
      active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-300 hover:text-white'
    }`}
  >
    {icon}
    {label}
  </button>
);

export default App;
