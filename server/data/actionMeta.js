// Single source of truth for per-action-type safety attributes.
// Consumed by the kill-switch read-only exemption (dispatchHalt.js),
// the impact preview surfaced on action records (routes/actions.js),
// and the dashboard high-blast-radius confirmation.
// When you add an action type to VALID_TYPES, add it here too.

const ACTION_META = {
  // read-only diagnostics
  list_processes:     { readOnly: true,  reversible: false, blastRadius: 'low', summary: 'Lists running processes' },
  list_installed_apps:{ readOnly: true,  reversible: false, blastRadius: 'low', summary: 'Lists installed applications' },
  disk_usage:         { readOnly: true,  reversible: false, blastRadius: 'low', summary: 'Reports disk usage' },
  network_diagnostic: { readOnly: true,  reversible: false, blastRadius: 'low', summary: 'Runs network diagnostics' },
  diagnose:           { readOnly: true,  reversible: false, blastRadius: 'low', summary: 'Collects a diagnostic report' },
  server_diagnostics: { readOnly: true,  reversible: false, blastRadius: 'low', summary: 'Collects server health diagnostics' },
  backup_check:       { readOnly: true,  reversible: false, blastRadius: 'low', summary: 'Checks backup health' },

  // mutating — reversible (a thing we changed, we can change back)
  restart_service:    { readOnly: false, reversible: true,  blastRadius: 'medium', summary: 'Restarts a single service' },
  restart_wifi:       { readOnly: false, reversible: true,  blastRadius: 'low',    summary: 'Restarts the Wi-Fi interface' },
  restart_audio:      { readOnly: false, reversible: true,  blastRadius: 'low',    summary: 'Restarts the audio service' },
  restart_app:        { readOnly: false, reversible: true,  blastRadius: 'low',    summary: 'Restarts an application' },

  // mutating — not cleanly reversible
  kill_process:       { readOnly: false, reversible: false, blastRadius: 'medium', summary: 'Terminates a process' },
  reboot:             { readOnly: false, reversible: false, blastRadius: 'high',   summary: 'Reboots the device' },
  flush_dns:          { readOnly: false, reversible: false, blastRadius: 'low',    summary: 'Flushes the DNS cache' },
  clear_app_cache:    { readOnly: false, reversible: false, blastRadius: 'low',    summary: 'Clears an app cache' },
  update_app:         { readOnly: false, reversible: false, blastRadius: 'medium', summary: 'Updates an application' },
  update_all:         { readOnly: false, reversible: false, blastRadius: 'medium', summary: 'Updates all applications' },
  empty_trash:        { readOnly: false, reversible: false, blastRadius: 'medium', summary: 'Empties the trash (permanent)' },
  clear_system_caches:{ readOnly: false, reversible: false, blastRadius: 'medium', summary: 'Clears system caches' },
  reset_printing_system:{ readOnly: false, reversible: false, blastRadius: 'medium', summary: 'Resets the printing system' },

  // mutating server actions
  disk_cleanup:       { readOnly: false, reversible: false, blastRadius: 'medium', summary: 'Deletes temp/cache files (permanent)' },
  restart_service_tree:{ readOnly: false, reversible: true,  blastRadius: 'high',   summary: 'Restarts a service and its dependents' },
  recycle_app_pool:   { readOnly: false, reversible: false, blastRadius: 'medium', summary: 'Recycles an IIS application pool' },
  iisreset:           { readOnly: false, reversible: false, blastRadius: 'high',   summary: 'Restarts ALL IIS sites/app pools on the server' },
  backup_run:         { readOnly: false, reversible: false, blastRadius: 'low',    summary: 'Runs a client data backup' },
  backup_snapshots:   { readOnly: true,  reversible: false, blastRadius: 'low',    summary: 'Lists available backup snapshots' },
  backup_test_restore:{ readOnly: true,  reversible: false, blastRadius: 'low',    summary: 'Verifies a snapshot restores cleanly (discarded)' },
  backup_restore:     { readOnly: false, reversible: true,  blastRadius: 'medium', summary: 'Restores a snapshot to a staging directory' },

  // containment actions (SP-B)
  isolate_host:    { readOnly: false, reversible: true,  blastRadius: 'high',   summary: 'Cut the device off the network except the Greyline management channel' },
  release_host:    { readOnly: false, reversible: true,  blastRadius: 'medium', summary: 'Restore normal network connectivity after isolation' },
  kill_encryptor:  { readOnly: false, reversible: false, blastRadius: 'high',   summary: 'Force-kill suspected ransomware process(es)' },

  // auto-IR (SP-C)
  backup_restore_in_place: { readOnly: false, reversible: false, blastRadius: 'high', summary: 'Restore a snapshot OVER live data on a contained host (irreversible)' },
  ransomware_rescan:       { readOnly: true,  reversible: false, blastRadius: 'low',  summary: 'Re-scan canaries to verify a host is clean after restore' },
  ransomware_rebaseline:   { readOnly: false, reversible: false, blastRadius: 'medium', summary: 'Reset ransomware canaries to a clean baseline — only after a human has confirmed the host is clean; it clears tamper evidence' },

  // decommission (dispatched ONLY by server/decommission.js — not in the
  // actions route's VALID_TYPES, so it can't be fired via POST /api/actions)
  agent_decommission: { readOnly: false, reversible: false, blastRadius: 'high', summary: 'Stops and disables the Greyline agent on this device (decommission)' },
};

function getImpact(type) {
  return ACTION_META[type] || null;
}

function isReadOnly(type) {
  return ACTION_META[type]?.readOnly === true;
}

module.exports = { ACTION_META, getImpact, isReadOnly };
