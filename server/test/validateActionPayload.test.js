import { describe, it, expect } from 'vitest';
import { validateActionPayload } from '../middleware/validateActionPayload.js';

describe('validateActionPayload', () => {
  it('accepts kill_process with pid', () => {
    expect(validateActionPayload('kill_process', { pid: 1234 })).toEqual({ ok: true });
  });
  it('accepts kill_process with name', () => {
    expect(validateActionPayload('kill_process', { name: 'node' })).toEqual({ ok: true });
  });
  it('rejects kill_process with injection in name', () => {
    const r = validateActionPayload('kill_process', { name: 'node; rm -rf /' });
    expect(r.ok).toBe(false);
  });
  it('rejects kill_process with negative pid', () => {
    expect(validateActionPayload('kill_process', { pid: -1 }).ok).toBe(false);
  });
  it('accepts restart_service with clean name', () => {
    expect(validateActionPayload('restart_service', { name: 'com.apple.smbd' }).ok).toBe(true);
  });
  it('rejects restart_service with space+operator', () => {
    expect(validateActionPayload('restart_service', { name: 'svc" & calc' }).ok).toBe(false);
  });
  it('rejects a leading-dash service/process name (argv option-injection)', () => {
    expect(validateActionPayload('restart_service', { name: '-svc' }).ok).toBe(false);
    expect(validateActionPayload('kill_process', { name: '--version' }).ok).toBe(false);
  });
  it('still accepts a normal dotted service name', () => {
    expect(validateActionPayload('restart_service', { name: 'com.apple.smbd' }).ok).toBe(true);
  });
  it('rejects a leading-dash network_diagnostic host but accepts a normal host/IP', () => {
    expect(validateActionPayload('network_diagnostic', { host: '-c100000' }).ok).toBe(false);
    expect(validateActionPayload('network_diagnostic', { host: '8.8.8.8' }).ok).toBe(true);
    expect(validateActionPayload('network_diagnostic', { host: 'example.com' }).ok).toBe(true);
  });
  it('accepts reboot with integer delay', () => {
    expect(validateActionPayload('reboot', { delay: 30 }).ok).toBe(true);
  });
  it('rejects reboot with non-integer delay', () => {
    expect(validateActionPayload('reboot', { delay: 'now' }).ok).toBe(false);
  });
  it('rejects unknown action type', () => {
    expect(validateActionPayload('run_command', { command: 'ls' }).ok).toBe(false);
  });
});

describe('restart_app', () => {
  it('accepts a registry key', () => {
    expect(validateActionPayload('restart_app', { app: 'chrome' }).ok).toBe(true);
  });

  it('accepts a display name with capitals (universal fallback)', () => {
    expect(validateActionPayload('restart_app', { app: 'WhatsApp' }).ok).toBe(true);
  });

  it('accepts a display name with spaces (universal fallback)', () => {
    expect(validateActionPayload('restart_app', { app: 'Microsoft Word' }).ok).toBe(true);
  });

  it('rejects missing app', () => {
    expect(validateActionPayload('restart_app', {}).ok).toBe(false);
  });

  it('rejects unsafe app name (shell metacharacters)', () => {
    expect(validateActionPayload('restart_app', { app: 'chrome; rm -rf /' }).ok).toBe(false);
  });

  it('rejects app name with quotes (could break AppleScript)', () => {
    expect(validateActionPayload('restart_app', { app: 'foo"bar' }).ok).toBe(false);
  });

  it('rejects leading dot or dash', () => {
    expect(validateActionPayload('restart_app', { app: '.hidden' }).ok).toBe(false);
    expect(validateActionPayload('restart_app', { app: '-rm' }).ok).toBe(false);
  });

  it('rejects non-string app', () => {
    expect(validateActionPayload('restart_app', { app: 42 }).ok).toBe(false);
  });
});

describe('clear_app_cache (registry-only)', () => {
  it('accepts a registry key', () => {
    expect(validateActionPayload('clear_app_cache', { app: 'teams' }).ok).toBe(true);
  });
  it('rejects display names with capitals (registry uses lowercase keys only)', () => {
    expect(validateActionPayload('clear_app_cache', { app: 'WhatsApp' }).ok).toBe(false);
  });
  it('rejects missing app', () => {
    expect(validateActionPayload('clear_app_cache', {}).ok).toBe(false);
  });
});

describe('update_app — universal package id', () => {
  it('accepts a legacy registry key', () => {
    expect(validateActionPayload('update_app', { app: 'chrome' }).ok).toBe(true);
  });
  it('accepts a winget-style package id', () => {
    expect(validateActionPayload('update_app', { app: 'Google.Chrome' }).ok).toBe(true);
    expect(validateActionPayload('update_app', { app: 'Microsoft.VisualStudioCode' }).ok).toBe(true);
    expect(validateActionPayload('update_app', { app: 'google-chrome' }).ok).toBe(true);
    expect(validateActionPayload('update_app', { app: '409183694' }).ok).toBe(true);
  });
  it('rejects shell-metacharacter junk and empty', () => {
    expect(validateActionPayload('update_app', { app: 'Chrome; rm -rf /' }).ok).toBe(false);
    expect(validateActionPayload('update_app', { app: '' }).ok).toBe(false);
    expect(validateActionPayload('update_app', {}).ok).toBe(false);
  });
});

describe('update_all', () => {
  it('needs no payload', () => {
    expect(validateActionPayload('update_all', {}).ok).toBe(true);
  });
});

describe('empty_trash', () => {
  it('accepts empty_trash with empty payload', () => {
    expect(validateActionPayload('empty_trash', {}).ok).toBe(true);
  });
});

describe('validateActionPayload — diagnose', () => {
  it('accepts the four focuses', () => {
    for (const focus of ['performance', 'general', 'app_crash', 'network']) {
      const payload = focus === 'app_crash' ? { focus, app: 'Zoom' } : { focus };
      expect(validateActionPayload('diagnose', payload).ok).toBe(true);
    }
  });
  it('rejects an unknown focus and a missing focus', () => {
    expect(validateActionPayload('diagnose', { focus: 'banana' }).ok).toBe(false);
    expect(validateActionPayload('diagnose', {}).ok).toBe(false);
  });
  it('app_crash requires a valid app name', () => {
    expect(validateActionPayload('diagnose', { focus: 'app_crash' }).ok).toBe(false);
    expect(validateActionPayload('diagnose', { focus: 'app_crash', app: 'Zoom' }).ok).toBe(true);
    expect(validateActionPayload('diagnose', { focus: 'app_crash', app: 'x; rm -rf /' }).ok).toBe(false);
  });
});

describe('validateActionPayload — server action types', () => {
  it('accepts server_diagnostics with valid report', () => {
    expect(validateActionPayload('server_diagnostics', { report: 'disk' }).ok).toBe(true);
  });
  it('accepts server_diagnostics with no report (defaults to all)', () => {
    expect(validateActionPayload('server_diagnostics', {}).ok).toBe(true);
  });
  it('rejects server_diagnostics with bad report', () => {
    expect(validateActionPayload('server_diagnostics', { report: 'bogus' }).ok).toBe(false);
  });
  it('rejects server_diagnostics with injection in service', () => {
    expect(validateActionPayload('server_diagnostics', { report: 'status', service: 'a b; c' }).ok).toBe(false);
  });
  it('accepts disk_cleanup with no targets', () => {
    expect(validateActionPayload('disk_cleanup', {}).ok).toBe(true);
  });
  it('accepts disk_cleanup with a valid target subset', () => {
    expect(validateActionPayload('disk_cleanup', { targets: ['temp', 'recycle_bin'] }).ok).toBe(true);
  });
  it('rejects disk_cleanup with an unknown target', () => {
    expect(validateActionPayload('disk_cleanup', { targets: ['temp', 'C:/Users'] }).ok).toBe(false);
  });
  it('accepts restart_service_tree with clean name', () => {
    expect(validateActionPayload('restart_service_tree', { name: 'W3SVC' }).ok).toBe(true);
  });
  it('rejects restart_service_tree with non-boolean kill_if_hung', () => {
    expect(validateActionPayload('restart_service_tree', { name: 'W3SVC', kill_if_hung: 'yes' }).ok).toBe(false);
  });
  it('accepts recycle_app_pool with a pool name containing a space', () => {
    expect(validateActionPayload('recycle_app_pool', { pool: 'Default App Pool' }).ok).toBe(true);
  });
  it('rejects recycle_app_pool with quote injection', () => {
    expect(validateActionPayload('recycle_app_pool', { pool: 'a";calc' }).ok).toBe(false);
  });
  it('accepts iisreset with empty payload', () => {
    expect(validateActionPayload('iisreset', {}).ok).toBe(true);
  });
  it('rejects disk_cleanup with an explicitly empty targets array', () => {
    expect(validateActionPayload('disk_cleanup', { targets: [] }).ok).toBe(false);
  });
  it('rejects recycle_app_pool with pool omitted', () => {
    expect(validateActionPayload('recycle_app_pool', {}).ok).toBe(false);
  });
  it('rejects restart_service_tree with name omitted', () => {
    expect(validateActionPayload('restart_service_tree', { kill_if_hung: true }).ok).toBe(false);
  });
});
