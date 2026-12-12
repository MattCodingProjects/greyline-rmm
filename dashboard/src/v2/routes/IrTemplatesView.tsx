import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import { useAuth } from '../providers/AuthProvider';
import { listIrTemplates, createIrTemplate, updateIrTemplate, deleteIrTemplate, resetIrTemplates, type IrTemplate } from '../lib/ir';

type EditablePhase = { title: string; targetOffsetMinutes: number; steps: Array<{ title: string; description: string }> };
const KINDS = ['generic', 'ransomware', 'phishing'] as const;

const INPUT = 'bg-black/40 border border-white/10 rounded text-[11px] text-slate-300 px-2 py-1';
const BTN = 'text-[10px] px-2 py-1 rounded border border-white/10 text-slate-400 hover:border-white/25';

export function IrTemplatesView() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [templates, setTemplates] = useState<IrTemplate[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<(typeof KINDS)[number]>('generic');
  const [phases, setPhases] = useState<EditablePhase[]>([]);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);

  function loadInto(t: IrTemplate) {
    setSelectedId(t.id);
    setName(t.name);
    setKind(t.incidentKindHint);
    setPhases(JSON.parse(JSON.stringify(t.phases)));
  }

  function refresh() {
    listIrTemplates().then((rows) => {
      if (!mountedRef.current) return;
      setTemplates(rows);
      const still = rows.find((t) => t.id === selectedId);
      if (!still) { setSelectedId(''); setPhases([]); }
    }).catch(() => toast.error('Could not load templates'));
  }
  useEffect(() => { mountedRef.current = true; refresh(); return () => { mountedRef.current = false; }; }, []);

  async function act(fn: () => Promise<unknown>, ok: string) {
    if (busy) return;
    setBusy(true);
    try { await fn(); toast.success(ok); refresh(); }
    catch (err) { toast.error(`Failed: ${(err as Error).message}`); }
    finally { if (mountedRef.current) setBusy(false); }
  }

  const payload = () => ({ name, incidentKindHint: kind, phases });
  const move = (arr: any[], i: number, dir: -1 | 1) => { const j = i + dir; if (j < 0 || j >= arr.length) return arr; const c = [...arr]; [c[i], c[j]] = [c[j], c[i]]; return c; };

  return (
    <div className="space-y-4 max-w-4xl mx-auto">
      <div className="flex items-center gap-3">
        <h1 className="text-lg text-slate-100 font-semibold">IR runbook templates</h1>
        {isAdmin && (
          <>
            <button disabled={busy} className={`ml-auto ${BTN}`}
              onClick={() => act(() => createIrTemplate({ name: 'New template', incidentKindHint: 'generic', phases: [{ title: 'Detection', targetOffsetMinutes: 0, steps: [{ title: 'First step', description: '' }] }] } as any), 'Template created')}>
              New template
            </button>
            <button disabled={busy} className={BTN}
              onClick={() => { if (!window.confirm('Reset all default IR templates? Custom templates are unaffected.')) return; act(() => resetIrTemplates(), 'Defaults restored'); }}>
              Reset defaults
            </button>
          </>
        )}
      </div>

      <DataPanel title="Templates">
        <ul className="divide-y divide-white/5">
          {templates.map((t) => (
            <li key={t.id} onClick={() => loadInto(t)}
              className={`px-4 py-2.5 cursor-pointer flex items-center gap-2 ${selectedId === t.id ? 'bg-white/5' : ''}`}>
              <span className="text-[12px] text-slate-200">{t.name}</span>
              <span className="text-[10px] text-slate-600">{t.incidentKindHint}</span>
              {t.isDefault && <span className="text-[9px] uppercase tracking-[1px] text-slate-500 border border-white/10 rounded px-1">default</span>}
            </li>
          ))}
        </ul>
      </DataPanel>

      {selectedId && (
        <DataPanel title="Editor">
          {!isAdmin && <p className="px-4 py-2 text-[10px] text-[#f0b150]">Read-only — template editing requires an admin account.</p>}
          <div className="px-4 py-3 space-y-3">
            <div className="flex items-center gap-2 flex-wrap">
              <input aria-label="Template name" value={name} disabled={!isAdmin} onChange={(e) => setName(e.target.value)} className={`${INPUT} flex-1`} />
              <select aria-label="Kind" value={kind} disabled={!isAdmin} onChange={(e) => setKind(e.target.value as any)} className={INPUT}>
                {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </div>
            {phases.map((p, pi) => (
              <div key={pi} className="border border-white/10 rounded p-3 space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <input aria-label={`Phase ${pi} title`} value={p.title} disabled={!isAdmin}
                    onChange={(e) => setPhases(phases.map((x, i) => i === pi ? { ...x, title: e.target.value } : x))} className={`${INPUT} flex-1`} />
                  <label className="text-[10px] text-slate-500">target (min)
                    <input aria-label={`Phase ${pi} target`} type="number" value={p.targetOffsetMinutes} disabled={!isAdmin}
                      onChange={(e) => setPhases(phases.map((x, i) => i === pi ? { ...x, targetOffsetMinutes: Math.max(0, Number(e.target.value) || 0) } : x))}
                      className={`${INPUT} w-20 ml-1`} />
                  </label>
                  {isAdmin && (
                    <span className="flex gap-1">
                      <button className={BTN} onClick={() => setPhases(move(phases, pi, -1))}>↑</button>
                      <button className={BTN} onClick={() => setPhases(move(phases, pi, 1))}>↓</button>
                      <button className={BTN} onClick={() => setPhases(phases.filter((_, i) => i !== pi))}>Remove phase</button>
                    </span>
                  )}
                </div>
                {p.steps.map((s, si) => (
                  <div key={si} className="flex items-center gap-2 flex-wrap pl-3">
                    <input aria-label={`Phase ${pi} step ${si} title`} value={s.title} disabled={!isAdmin}
                      onChange={(e) => setPhases(phases.map((x, i) => i === pi ? { ...x, steps: x.steps.map((y, j) => j === si ? { ...y, title: e.target.value } : y) } : x))}
                      className={`${INPUT} flex-1`} />
                    <input aria-label={`Phase ${pi} step ${si} description`} value={s.description} disabled={!isAdmin} placeholder="description"
                      onChange={(e) => setPhases(phases.map((x, i) => i === pi ? { ...x, steps: x.steps.map((y, j) => j === si ? { ...y, description: e.target.value } : y) } : x))}
                      className={`${INPUT} flex-1`} />
                    {isAdmin && (
                      <span className="flex gap-1">
                        <button className={BTN} onClick={() => setPhases(phases.map((x, i) => i === pi ? { ...x, steps: move(x.steps, si, -1) } : x))}>↑</button>
                        <button className={BTN} onClick={() => setPhases(phases.map((x, i) => i === pi ? { ...x, steps: move(x.steps, si, 1) } : x))}>↓</button>
                        <button className={BTN} onClick={() => setPhases(phases.map((x, i) => i === pi ? { ...x, steps: x.steps.filter((_, j) => j !== si) } : x))}>✕</button>
                      </span>
                    )}
                  </div>
                ))}
                {isAdmin && (
                  <button className={BTN} onClick={() => setPhases(phases.map((x, i) => i === pi ? { ...x, steps: [...x.steps, { title: 'New step', description: '' }] } : x))}>
                    Add step
                  </button>
                )}
              </div>
            ))}
            {isAdmin && (
              <div className="flex items-center gap-2">
                <button className={BTN} onClick={() => setPhases([...phases, { title: 'New phase', targetOffsetMinutes: 0, steps: [{ title: 'New step', description: '' }] }])}>Add phase</button>
                <button disabled={busy} className="text-[11px] px-3 py-1.5 rounded border border-[#3dd68c]/40 text-[#3dd68c] hover:border-[#3dd68c]"
                  onClick={() => act(() => updateIrTemplate(selectedId, payload() as any), 'Template saved')}>Save template</button>
                <button disabled={busy} className={BTN}
                  onClick={() => { if (!window.confirm('Delete this template? This cannot be undone.')) return; act(() => deleteIrTemplate(selectedId), 'Template deleted'); }}>
                  Delete template
                </button>
              </div>
            )}
          </div>
        </DataPanel>
      )}
    </div>
  );
}
