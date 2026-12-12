import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import {
  listTrainingModules, listTrainingPacks, createTrainingPack, redraftPack, approvePackNarrative,
  listTrainingSessions, recordTrainingSession, deleteTrainingSession,
  type TrainingModule, type TrainingPack, type TrainingSession,
} from '../lib/training';

const INPUT = 'bg-black/40 border border-white/10 rounded text-[11px] text-slate-300 px-2 py-1';
const BTN = 'text-[10px] px-2 py-1 rounded border border-white/10 text-slate-400 hover:border-white/25';
const PRIMARY = 'text-[11px] px-3 py-1 rounded border border-[#5d69dd] text-[#707ceb] hover:bg-[#5d69dd]/10';

function fmtDate(ms: number) { return new Date(ms).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }); }
function todayLocal() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

export function CustomerTrainingPanel({ companyId }: { companyId: string }) {
  const [modules, setModules] = useState<TrainingModule[]>([]);
  const [packs, setPacks] = useState<TrainingPack[]>([]);
  const [sessions, setSessions] = useState<TrainingSession[]>([]);
  const [busy, setBusy] = useState(false);
  // pack creation
  const [picking, setPicking] = useState(false);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  // narrative editor
  const [openPackId, setOpenPackId] = useState('');
  const [overview, setOverview] = useState('');
  const [intros, setIntros] = useState<Record<string, string>>({});
  // session form
  const [recording, setRecording] = useState(false);
  const [date, setDate] = useState('');
  const [topics, setTopics] = useState('');
  const [audience, setAudience] = useState('');
  const [notes, setNotes] = useState('');

  function refresh() {
    listTrainingPacks(companyId).then(setPacks).catch(() => toast.error('Could not load training packs'));
    listTrainingSessions(companyId).then(setSessions).catch(() => {});
  }

  useEffect(() => {
    let cancelled = false;
    setPicking(false);
    setOpenPackId('');
    setRecording(false);
    listTrainingModules().then((rows) => {
      if (cancelled) return;
      setModules(rows);
      setChecked(Object.fromEntries(rows.map((m) => [m.id, true])));
    }).catch(() => {});
    listTrainingPacks(companyId).then((rows) => { if (!cancelled) setPacks(rows); }).catch(() => { if (!cancelled) toast.error('Could not load training packs'); });
    listTrainingSessions(companyId).then((rows) => { if (!cancelled) setSessions(rows); }).catch(() => {});
    return () => { cancelled = true; };
  }, [companyId]);

  const openPack = packs.find((p) => p.id === openPackId) ?? null;

  function openEditor(p: TrainingPack) {
    setOpenPackId(p.id);
    // Approved text wins (re-editing an approved pack); otherwise the AI draft prefills.
    const src = p.narrative.approved ?? p.narrative.draft;
    setOverview(src?.overview ?? '');
    setIntros(Object.fromEntries(p.modules.map((m) => [m.slug, src?.moduleIntros?.[m.slug] ?? ''])));
  }

  async function create() {
    const ids = modules.filter((m) => checked[m.id]).map((m) => m.id);
    if (ids.length === 0) { toast.error('Pick at least one module'); return; }
    setBusy(true);
    try {
      const p = await createTrainingPack(companyId, ids);
      toast.success('Training pack created');
      setPicking(false);
      setPacks((prev) => [p, ...prev]);
      openEditor(p);
    } catch (e) { toast.error(`Create failed: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  async function approve() {
    if (!openPack) return;
    setBusy(true);
    try {
      const updated = await approvePackNarrative(openPack.id, { overview, moduleIntros: intros });
      toast.success('Narrative approved — the pack can now be opened');
      setPacks((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    } catch (e) { toast.error(`Approve failed: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  async function redraft() {
    if (!openPack) return;
    setBusy(true);
    try {
      const updated = await redraftPack(openPack.id);
      setPacks((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      if (updated.redrafted) {
        setOverview(updated.narrative.draft?.overview ?? '');
        setIntros(Object.fromEntries(updated.modules.map((m) => [m.slug, updated.narrative.draft?.moduleIntros?.[m.slug] ?? ''])));
        toast.success('New draft ready');
      } else {
        toast.error('No draft available (AI unavailable) — write the text manually');
      }
    } catch (e) { toast.error(`Redraft failed: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  async function saveSession() {
    const noon = date ? new Date(`${date}T12:00:00`).getTime() : NaN;
    const deliveredAt = Number.isFinite(noon) ? Math.min(noon, Date.now()) : NaN;
    if (!Number.isFinite(deliveredAt)) { toast.error('Pick a delivery date'); return; }
    const audienceCount = Number(audience);
    if (audience.trim() === '' || !Number.isInteger(audienceCount) || audienceCount < 0) { toast.error('Attendees must be a whole number'); return; }
    setBusy(true);
    try {
      await recordTrainingSession({
        companyId, deliveredAt,
        topics: topics.split(',').map((t) => t.trim()).filter(Boolean),
        audienceCount, notes, packId: null,
      });
      toast.success('Delivery recorded');
      setRecording(false); setDate(''); setTopics(''); setAudience(''); setNotes('');
      refresh();
    } catch (e) { toast.error(`Record failed: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  async function removeSession(id: string) {
    if (!window.confirm('Delete this delivery record?')) return;
    try {
      await deleteTrainingSession(id);
      refresh();
    } catch (e) { toast.error(`Delete failed: ${(e as Error).message}`); }
  }

  return (
    <DataPanel title="Awareness training">
      <div className="px-4 py-3 space-y-3">
        {/* Packs */}
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-slate-400">Personalised training packs</span>
          <button className={BTN} onClick={() => setPicking((v) => !v)}>New training pack</button>
        </div>
        {picking && (
          <div className="border border-white/10 rounded p-2 space-y-1">
            {modules.map((m) => (
              <label key={m.id} className="flex items-center gap-2 text-[12px] text-slate-200">
                <input type="checkbox" checked={!!checked[m.id]} onChange={() => setChecked((prev) => ({ ...prev, [m.id]: !prev[m.id] }))} />
                {m.title}
              </label>
            ))}
            <button className={PRIMARY} onClick={create} disabled={busy}>{busy ? 'Creating…' : 'Create pack'}</button>
          </div>
        )}
        {packs.length === 0 && !picking && <p className="text-[11px] text-slate-500">No packs yet.</p>}
        {packs.map((p) => (
          <div key={p.id} className="border border-white/10 rounded p-2">
            <div className="flex items-center justify-between">
              <button className="text-[12px] text-slate-200 hover:underline" onClick={() => openEditor(p)}>
                Pack · {fmtDate(p.createdAt)} · {p.modules.length} module{p.modules.length === 1 ? '' : 's'}
              </button>
              <div className="flex items-center gap-2">
                {p.narrative.approved
                  ? <Link to={`/security/training/pack/${p.id}`} className="text-[10px] text-[#707ceb] hover:underline">Open pack →</Link>
                  : <span className="text-[9px] uppercase text-amber-400/80">awaiting approval</span>}
              </div>
            </div>
            {openPackId === p.id && (
              <div className="mt-2 space-y-2">
                <p className="text-[10px] text-slate-500">
                  Review and edit before approving — nothing below is client-visible until you approve it.
                </p>
                <label className="block text-[10px] text-slate-500 uppercase">Overview
                  <textarea aria-label="Overview" className={`${INPUT} w-full mt-1`} rows={3} value={overview} onChange={(e) => setOverview(e.target.value)} />
                </label>
                {p.modules.map((m) => (
                  <label key={m.slug} className="block text-[10px] text-slate-500 uppercase">Intro — {m.title}
                    <textarea aria-label={`Intro for ${m.title}`} className={`${INPUT} w-full mt-1`} rows={2}
                      value={intros[m.slug] ?? ''} onChange={(e) => setIntros((prev) => ({ ...prev, [m.slug]: e.target.value }))} />
                  </label>
                ))}
                <div className="flex items-center gap-2">
                  <button className={PRIMARY} onClick={approve} disabled={busy}>Approve narrative</button>
                  <button className={BTN} onClick={redraft} disabled={busy}>Redraft with AI</button>
                </div>
              </div>
            )}
          </div>
        ))}

        {/* Sessions */}
        <div className="flex items-center justify-between pt-2 border-t border-white/5">
          <span className="text-[11px] text-slate-400">Delivery records (POPIA evidence)</span>
          <button className={BTN} onClick={() => setRecording((v) => !v)}>Record delivery</button>
        </div>
        {recording && (
          <div className="border border-white/10 rounded p-2 space-y-2">
            <label className="block text-[10px] text-slate-500 uppercase">Delivered on
              <input aria-label="Delivered on" type="date" className={`${INPUT} w-full mt-1`} value={date}
                max={todayLocal()} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="block text-[10px] text-slate-500 uppercase">Topics (comma-separated)
              <input aria-label="Topics" className={`${INPUT} w-full mt-1`} value={topics} onChange={(e) => setTopics(e.target.value)} />
            </label>
            <label className="block text-[10px] text-slate-500 uppercase">Attendees
              <input aria-label="Attendees" type="number" min={0} className={`${INPUT} w-full mt-1`} value={audience} onChange={(e) => setAudience(e.target.value)} />
            </label>
            <label className="block text-[10px] text-slate-500 uppercase">Notes
              <textarea aria-label="Notes" className={`${INPUT} w-full mt-1`} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            <button className={PRIMARY} onClick={saveSession} disabled={busy}>{busy ? 'Saving…' : 'Save session'}</button>
          </div>
        )}
        {sessions.map((s) => (
          <div key={s.id} className="flex items-center justify-between text-[11px] text-slate-300">
            <span>{fmtDate(s.deliveredAt)} · {s.topics.join(', ') || 'no topics listed'} · {s.audienceCount} attendees</span>
            <button className="text-[10px] text-slate-500 hover:text-red-400" onClick={() => removeSession(s.id)}>Delete</button>
          </div>
        ))}
      </div>
    </DataPanel>
  );
}
