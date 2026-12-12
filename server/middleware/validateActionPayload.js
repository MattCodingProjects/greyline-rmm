// First char anchored to alphanumeric (blocks a leading-dash value being read as
// an option/flag by systemctl/launchctl/killall — argv option-injection), matching
// the other hardened validators (APP_NAME/APP_POOL/PKG_ID). Body allows dot/underscore/hyphen.
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// APP_KEY is strict — only registry keys (lowercase, no spaces). Used by
// clear_app_cache which requires curated per-app metadata.
const APP_KEY = /^[a-z0-9_-]{1,32}$/;
// Package id for update_app: winget ids (Google.Chrome), brew cask tokens
// (google-chrome), or App Store numeric ids. No shell metacharacters.
const PKG_ID = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,127}$/;
// APP_NAME is looser — allows any display name. Used by restart_app which
// works universally: registry entry → curated graceful-quit; otherwise →
// best-effort AppleScript quit / taskkill by display name.
// Starts alphanumeric (no leading dot/dash); body allows letters, digits,
// spaces, dots, underscores, hyphens. No quotes or shell metacharacters.
const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
// IIS app-pool display name — alnum start, then letters/digits/space/._-. No quotes/metachars.
const APP_POOL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

function validateActionPayload(type, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'payload must be an object' };
  }
  switch (type) {
    case 'kill_process': {
      const { pid, name } = payload;
      if (pid !== undefined) {
        if (!Number.isInteger(pid) || pid < 1) return { ok: false, error: 'pid must be a positive integer' };
        return { ok: true };
      }
      if (typeof name === 'string' && SAFE_NAME.test(name)) return { ok: true };
      return { ok: false, error: 'pid or safe process name required' };
    }
    case 'restart_service': {
      const { name } = payload;
      if (typeof name === 'string' && SAFE_NAME.test(name)) return { ok: true };
      return { ok: false, error: 'name must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' };
    }
    case 'reboot': {
      const { delay } = payload;
      if (delay === undefined) return { ok: true };
      if (!Number.isInteger(delay) || delay < 0 || delay > 3600) return { ok: false, error: 'delay must be integer 0..3600' };
      return { ok: true };
    }
    case 'list_processes':
    case 'list_installed_apps':
    case 'disk_usage':
    case 'flush_dns':
    case 'empty_trash':
    case 'clear_system_caches':
    case 'reset_printing_system':
    case 'restart_audio':
      return { ok: true };
    case 'network_diagnostic': {
      const { host } = payload;
      if (host === undefined) return { ok: true };  // defaults to 8.8.8.8 in agent
      // First char alphanumeric (a valid DNS label / IP never starts with a dash
      // or dot anyway) → blocks a leading-dash host being read as a ping/traceroute flag.
      if (typeof host !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/.test(host)) {
        return { ok: false, error: 'host must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$' };
      }
      return { ok: true };
    }
    case 'restart_wifi': {
      const { interface: iface } = payload;
      if (iface === undefined) return { ok: true };  // defaults to en0 (mac) in agent
      if (typeof iface !== 'string' || !/^en[0-9]{1,2}$/.test(iface)) {
        return { ok: false, error: 'interface must match ^en[0-9]{1,2}$' };
      }
      return { ok: true };
    }
    case 'restart_app': {
      const { app } = payload;
      if (typeof app === 'string' && APP_NAME.test(app)) return { ok: true };
      return { ok: false, error: 'app must match ^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$' };
    }
    case 'clear_app_cache': {
      const { app } = payload;
      if (typeof app === 'string' && APP_KEY.test(app)) return { ok: true };
      return { ok: false, error: 'app must be a registered key matching ^[a-z0-9_-]{1,32}$' };
    }
    case 'update_app': {
      const { app } = payload;
      if (typeof app === 'string' && PKG_ID.test(app)) return { ok: true };
      return { ok: false, error: 'app must be a package id matching ^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,127}$' };
    }
    case 'update_all':
      return { ok: true };
    case 'diagnose': {
      const { focus, app } = payload;
      const FOCUSES = ['performance', 'general', 'app_crash', 'network'];
      if (typeof focus !== 'string' || !FOCUSES.includes(focus)) {
        return { ok: false, error: `focus must be one of ${FOCUSES.join(', ')}` };
      }
      if (focus === 'app_crash') {
        if (typeof app !== 'string' || !APP_NAME.test(app)) {
          return { ok: false, error: 'app_crash requires app matching ^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$' };
        }
      }
      return { ok: true };
    }
    case 'server_diagnostics': {
      const REPORTS = ['status', 'eventlog', 'topproc', 'disk', 'updates', 'all'];
      const { report, service } = payload;
      const r = report === undefined ? 'all' : report;
      if (!REPORTS.includes(r)) return { ok: false, error: `report must be one of ${REPORTS.join(', ')}` };
      if (service !== undefined && (typeof service !== 'string' || !SAFE_NAME.test(service))) {
        return { ok: false, error: 'service must match ^[A-Za-z0-9._-]{1,64}$' };
      }
      return { ok: true };
    }
    case 'disk_cleanup': {
      const ALLOWED = ['temp', 'windows_update_cache', 'recycle_bin'];
      const { targets } = payload;
      if (targets === undefined) return { ok: true };
      if (!Array.isArray(targets) || targets.length === 0 || targets.some(t => !ALLOWED.includes(t))) {
        return { ok: false, error: `targets must be a non-empty subset of ${ALLOWED.join(', ')}` };
      }
      return { ok: true };
    }
    case 'restart_service_tree': {
      const { name, kill_if_hung } = payload;
      if (!(typeof name === 'string' && SAFE_NAME.test(name))) {
        return { ok: false, error: 'name must match ^[A-Za-z0-9._-]{1,64}$' };
      }
      if (kill_if_hung !== undefined && typeof kill_if_hung !== 'boolean') {
        return { ok: false, error: 'kill_if_hung must be a boolean' };
      }
      return { ok: true };
    }
    case 'recycle_app_pool': {
      const { pool } = payload;
      if (typeof pool === 'string' && APP_POOL.test(pool)) return { ok: true };
      return { ok: false, error: 'pool must match ^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$' };
    }
    case 'iisreset':
    case 'backup_run':
    case 'backup_check':
    case 'backup_snapshots':
    case 'ransomware_rescan':
      return { ok: true };
    case 'backup_test_restore':
    case 'backup_restore': {
      const keys = Object.keys(payload);
      if (keys.some(k => k !== 'snapshotId')) return { ok: false, error: 'only snapshotId is allowed' };
      const { snapshotId } = payload;
      if (snapshotId === undefined) return { ok: true };
      if (typeof snapshotId === 'string' && (/^[A-Za-z0-9]{6,64}$/.test(snapshotId) || snapshotId === 'latest')) {
        return { ok: true };
      }
      return { ok: false, error: 'snapshotId must match ^[A-Za-z0-9]{6,64}$ or be "latest"' };
    }
    case 'backup_restore_in_place': {
      const keys = Object.keys(payload);
      if (keys.some(k => k !== 'snapshotId')) return { ok: false, error: 'only snapshotId is allowed' };
      const { snapshotId } = payload;
      if (typeof snapshotId === 'string' && /^[A-Za-z0-9]{6,64}$/.test(snapshotId) && snapshotId.toLowerCase() !== 'latest') return { ok: true };
      return { ok: false, error: 'snapshotId is required and must match ^[A-Za-z0-9]{6,64}$ (no "latest")' };
    }
    case 'release_host':
      return { ok: true };
    case 'isolate_host': {
      const { allowHosts } = payload;
      if (allowHosts === undefined) return { ok: true };
      if (!Array.isArray(allowHosts)) return { ok: false, error: 'allowHosts must be an array' };
      const HOST = /^[A-Za-z0-9._-]{1,253}$/;
      if (!allowHosts.every(h => typeof h === 'string' && HOST.test(h))) {
        return { ok: false, error: 'each allowHost must match ^[A-Za-z0-9._-]{1,253}$' };
      }
      return { ok: true };
    }
    case 'kill_encryptor': {
      const { pids, names } = payload;
      if (pids !== undefined) {
        if (!Array.isArray(pids) || !pids.every(p => Number.isInteger(p) && p > 0)) {
          return { ok: false, error: 'pids must be an array of positive integers' };
        }
      }
      if (names !== undefined) {
        const SAFE = /^[A-Za-z0-9._-]{1,64}$/;
        if (!Array.isArray(names) || !names.every(n => typeof n === 'string' && SAFE.test(n))) {
          return { ok: false, error: 'names must be an array of ^[A-Za-z0-9._-]{1,64}$' };
        }
      }
      return { ok: true };
    }
    default:
      return { ok: false, error: `unknown action type: ${type}` };
  }
}

module.exports = { validateActionPayload };
