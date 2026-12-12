import { describe, it, expect } from 'vitest';
import { ACTION_META, isReadOnly, getImpact } from '../data/actionMeta.js';

describe('actionMeta', () => {
  it('classifies read-only diagnostics as readOnly', () => {
    for (const t of ['server_diagnostics', 'disk_usage', 'list_processes', 'network_diagnostic', 'diagnose', 'backup_check', 'list_installed_apps']) {
      expect(isReadOnly(t)).toBe(true);
    }
  });
  it('classifies mutating actions as not readOnly', () => {
    for (const t of ['iisreset', 'disk_cleanup', 'restart_service', 'reboot', 'recycle_app_pool', 'restart_service_tree']) {
      expect(isReadOnly(t)).toBe(false);
    }
  });
  it('marks irreversible actions reversible:false with high blast radius', () => {
    expect(getImpact('iisreset')).toMatchObject({ reversible: false, blastRadius: 'high' });
    expect(getImpact('disk_cleanup')).toMatchObject({ reversible: false });
    expect(getImpact('reboot')).toMatchObject({ reversible: false, blastRadius: 'high' });
  });
  it('marks restart_service reversible (we can start what we stopped)', () => {
    expect(getImpact('restart_service')).toMatchObject({ reversible: true });
  });
  it('returns null impact for an unknown type', () => {
    expect(getImpact('not_a_real_action')).toBeNull();
  });
  it('every VALID_TYPES action has metadata', async () => {
    // This previously asserted only that ACTION_META had >= 20 keys and
    // contained 'iisreset' — it never looked at VALID_TYPES, so the drift it
    // claimed to guard against would have sailed straight through. Now it
    // actually compares the two lists.
    const actions = await import('../routes/actions.js');
    const valid = actions.default?.VALID_TYPES || actions.VALID_TYPES;
    expect(Array.isArray(valid)).toBe(true);
    const missing = valid.filter((t) => !(t in ACTION_META));
    expect(missing).toEqual([]);
  });

  it('has no metadata for actions that are not dispatchable', async () => {
    // Reverse drift: a stale meta entry would show a phantom action in the
    // pre-flight UI. `agent_decommission` is the one deliberate exception —
    // it is dispatched only by the decommission flow, never via /api/actions.
    const NOT_DISPATCHABLE = ['agent_decommission'];
    const actions = await import('../routes/actions.js');
    const valid = actions.default?.VALID_TYPES || actions.VALID_TYPES;
    const extra = Object.keys(ACTION_META).filter(
      (t) => !valid.includes(t) && !NOT_DISPATCHABLE.includes(t),
    );
    expect(extra).toEqual([]);
  });
});
