import React, { useEffect, useState } from 'react';
import { Check, Save, Settings2 } from 'lucide-react';
import { api, BrandConfigItem } from '../api';

const ALL_ACTIONS: Array<'reattempt' | 'address_update' | 'prepaid' | 'rto'> = ['reattempt', 'address_update', 'prepaid', 'rto'];
const ALL_LANGS: Array<'en' | 'hinglish' | 'hi' | 'ta'> = ['en', 'hinglish', 'hi', 'ta'];

export const BrandConfigView: React.FC = () => {
  const [brands, setBrands] = useState<BrandConfigItem[]>([]);
  const [savedBrand, setSavedBrand] = useState<string | null>(null);

  useEffect(() => {
    api.listBrands().then((r) => setBrands(r.brands)).catch(() => {});
  }, []);

  const updateField = (idx: number, patch: Partial<BrandConfigItem>) => {
    setBrands((prev) => prev.map((b, i) => (i === idx ? { ...b, ...patch } : b)));
  };

  const toggleItem = <T extends string>(arr: T[], item: T): T[] =>
    arr.includes(item) ? (arr.length > 1 ? arr.filter((x) => x !== item) : arr) : [...arr, item];

  const handleSave = async (b: BrandConfigItem) => {
    await api.saveBrand(b.brand, {
      tone: b.tone,
      allowedActions: b.allowedActions,
      languages: b.languages,
      enableVoiceEscalation: b.enableVoiceEscalation,
      maxReminders: b.maxReminders,
      customSignoff: b.customSignoff,
    });
    setSavedBrand(b.brand);
    setTimeout(() => setSavedBrand(null), 2000);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <Settings2 className="h-5 w-5 text-indigo-600" />
          <h2 className="text-lg font-extrabold text-slate-900">G2 Brand Policy & Tone Configuration</h2>
        </div>
        <p className="mt-1 text-sm text-slate-500">
          Customize allowed recovery actions, languages, voice escalation, and tone per D2C brand. Changes immediately govern live AI conversations.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {brands.map((b, idx) => (
          <div key={b.brand} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">{b.brand}</h3>
              <button
                onClick={() => handleSave(b)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-white transition ${
                  savedBrand === b.brand ? 'bg-emerald-600' : 'bg-slate-900 hover:bg-slate-700'
                }`}
              >
                {savedBrand === b.brand ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
                {savedBrand === b.brand ? 'Saved' : 'Save'}
              </button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-slate-500">Tone</label>
                <select
                  value={b.tone}
                  onChange={(e) => updateField(idx, { tone: e.target.value as any })}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                >
                  <option value="friendly">Friendly</option>
                  <option value="warm">Warm</option>
                  <option value="professional">Professional</option>
                  <option value="concise">Concise</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-500">Voice Escalation</label>
                <button
                  onClick={() => updateField(idx, { enableVoiceEscalation: !b.enableVoiceEscalation })}
                  className={`w-full rounded-lg border px-2.5 py-1.5 font-semibold ${
                    b.enableVoiceEscalation ? 'border-purple-300 bg-purple-50 text-purple-800' : 'border-slate-200 bg-slate-50 text-slate-500'
                  }`}
                >
                  {b.enableVoiceEscalation ? 'Enabled (after 1 reminder)' : 'Disabled'}
                </button>
              </div>
            </div>

            <div className="mt-3">
              <div className="mb-1 text-[11px] font-semibold text-slate-500">Allowed Actions</div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_ACTIONS.map((act) => {
                  const on = b.allowedActions.includes(act);
                  return (
                    <button
                      key={act}
                      onClick={() => updateField(idx, { allowedActions: toggleItem(b.allowedActions, act) })}
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                        on ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-400'
                      }`}
                    >
                      {act}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-3">
              <div className="mb-1 text-[11px] font-semibold text-slate-500">Languages</div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_LANGS.map((l) => {
                  const on = b.languages.includes(l);
                  return (
                    <button
                      key={l}
                      onClick={() => updateField(idx, { languages: toggleItem(b.languages, l) })}
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                        on ? 'border-indigo-300 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-white text-slate-400'
                      }`}
                    >
                      {l}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
