import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import { useAuth } from '../providers/AuthProvider';
import { listTrainingModules, createTrainingModule, updateTrainingModule, deleteTrainingModule, resetTrainingModules, type TrainingModule, type TrainingSection } from '../lib/training';

const INPUT = 'bg-black/40 border border-white/10 rounded text-[11px] text-slate-300 px-2 py-1';
const BTN = 'text-[10px] px-2 py-1 rounded border border-white/10 text-slate-400 hover:border-white/25';

export function TrainingModulesView() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [modules, setModules] = useState<TrainingModule[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [sections, setSections] = useState<TrainingSection[]>([]);
  const [busy, setBusy] = useState(false);

  function loadInto(m: TrainingModule) {
    setSelectedId(m.id); setSlug(m.slug); setTitle(m.title); setSummary(m.summary);
    setSections(JSON.parse(JSON.stringify(m.sections)));
  }

  function refresh(selectId?: string) {
    listTrainingModules().then((rows) => {
      setModules(rows);
      const pick = rows.find((m) => m.id === (selectId ?? selectedId));
      if (pick) loadInto(pick);
    }).catch(() => toast.error('Could not load training modules'));
  }

  useEffect(() => { refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = modules.find((m) => m.id === selectedId) ?? null;

  async function save() {
    if (!selected) return;
    setBusy(true);
    try {
      await updateTrainingModule(selected.id, { slug, title, summary, sections });
      toast.success('Module saved');
      refresh(selected.id);
    } catch (e) { toast.error(`Save failed: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  async function addModule() {
    setBusy(true);
    try {
      const row = await createTrainingModule({ slug: `new-module-${Date.now() % 100000}`, title: 'New module', summary: '', sections: [] });
      toast.success('Module created');
      refresh(row.id);
    } catch (e) { toast.error(`Create failed: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  async function remove() {
    if (!selected || !window.confirm(`Delete module "${selected.title}"?`)) return;
    setBusy(true);
    try {
      await deleteTrainingModule(selected.id);
      toast.success('Module deleted');
      setSelectedId('');
      refresh();
    } catch (e) { toast.error(`Delete failed: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  async function reset() {
    if (!window.confirm('Restore the default modules? Custom modules are kept.')) return;
    setBusy(true);
    try {
      setModules(await resetTrainingModules());
      setSelectedId('');
      toast.success('Defaults restored');
    } catch (e) { toast.error(`Reset failed: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  function setSection(i: number, patch: Partial<TrainingSection>) {
    setSections((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  }

  return (
    <div className="p-4 grid grid-cols-[260px_1fr] gap-4">
      <DataPanel title="Training modules">
        <div className="p-2 space-y-1">
          {modules.map((m) => (
            <button key={m.id} onClick={() => loadInto(m)}
              className={`w-full text-left px-2 py-1.5 rounded text-[12px] ${m.id === selectedId ? 'bg-white/10 text-slate-100' : 'text-slate-300 hover:bg-white/5'}`}>
              {m.title}
              {m.isDefault && <span className="ml-2 text-[9px] text-slate-500 uppercase">default</span>}
            </button>
          ))}
          {isAdmin && (
            <div className="flex gap-2 pt-2">
              <button className={BTN} onClick={addModule} disabled={busy}>+ New module</button>
              <button className={BTN} onClick={reset} disabled={busy}>Reset defaults</button>
            </div>
          )}
        </div>
      </DataPanel>
      <DataPanel title={selected ? `Edit: ${selected.title}` : 'Select a module'}>
        {!selected ? (
          <p className="px-4 py-3 text-[11px] text-slate-500">Pick a module on the left{isAdmin ? ' or create a new one' : ''}.</p>
        ) : (
          <div className="px-4 py-3 space-y-3">
            {!isAdmin && <p className="text-[10px] text-amber-400/80">Read-only — module editing requires the admin role.</p>}
            <label className="block text-[10px] text-slate-500 uppercase">Module title
              <input aria-label="Module title" className={`${INPUT} w-full mt-1`} value={title} disabled={!isAdmin} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="block text-[10px] text-slate-500 uppercase">Slug
              <input aria-label="Module slug" className={`${INPUT} w-full mt-1`} value={slug} disabled={!isAdmin} onChange={(e) => setSlug(e.target.value)} />
            </label>
            <label className="block text-[10px] text-slate-500 uppercase">Summary
              <textarea aria-label="Module summary" className={`${INPUT} w-full mt-1`} rows={2} value={summary} disabled={!isAdmin} onChange={(e) => setSummary(e.target.value)} />
            </label>
            <div className="space-y-2">
              {sections.map((s, i) => (
                <div key={i} className="border border-white/10 rounded p-2 space-y-1">
                  <div className="flex gap-2">
                    <input aria-label={`Section ${i} heading`} className={`${INPUT} flex-1`} value={s.heading} disabled={!isAdmin} onChange={(e) => setSection(i, { heading: e.target.value })} />
                    {isAdmin && <button className={BTN} onClick={() => setSections((prev) => prev.filter((_, idx) => idx !== i))}>Remove</button>}
                  </div>
                  <textarea aria-label={`Section ${i} body`} className={`${INPUT} w-full`} rows={3} value={s.body} disabled={!isAdmin} onChange={(e) => setSection(i, { body: e.target.value })} />
                </div>
              ))}
              {isAdmin && <button className={BTN} onClick={() => setSections((prev) => [...prev, { heading: '', body: '' }])}>+ Add section</button>}
            </div>
            {isAdmin && (
              <div className="flex items-center gap-2 pt-1">
                <button className="text-[11px] px-3 py-1 rounded border border-[#5d69dd] text-[#707ceb] hover:bg-[#5d69dd]/10" onClick={save} disabled={busy}>
                  {busy ? 'Saving…' : 'Save module'}
                </button>
                {!selected.isDefault && <button className={BTN} onClick={remove} disabled={busy}>Delete module</button>}
              </div>
            )}
          </div>
        )}
      </DataPanel>
    </div>
  );
}
