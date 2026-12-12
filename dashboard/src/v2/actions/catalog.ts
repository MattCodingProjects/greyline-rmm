//
// Single source of truth for the remote-action dispatcher. Patterns MUST mirror
// server/middleware/validateActionPayload.js (the server stays the authority).
export type ActionType =
  | 'disk_usage' | 'network_diagnostic' | 'flush_dns' | 'restart_wifi'
  | 'reboot' | 'restart_service' | 'kill_process'
  | 'restart_app' | 'clear_app_cache' | 'update_app' | 'update_all'
  | 'empty_trash' | 'clear_system_caches'
  | 'reset_printing_system' | 'restart_audio'

export type ActionCategory =
  | 'Diagnostics' | 'Network' | 'Power' | 'Processes' | 'Apps' | 'Maintenance' | 'System'

export type ActionInput = {
  name: string
  label: string
  kind: 'text' | 'int' | 'pid-or-name' | 'app-display' | 'app-key'
  required?: boolean
  default?: string
  placeholder?: string
  pattern?: RegExp
  help?: string
  macOnly?: boolean
}

export type ActionDef = {
  key: ActionType
  label: string
  description: string
  category: ActionCategory
  inputs: ActionInput[]
  destructive?: boolean
  privileged?: boolean
  os?: Array<'darwin' | 'win32'>
  resultMode: 'wait' | 'fire'
  rateLimit?: string
}

export const CATEGORY_ORDER: ActionCategory[] = [
  'Diagnostics', 'Network', 'Power', 'Processes', 'Apps', 'Maintenance', 'System',
]

const SAFE_NAME = /^[A-Za-z0-9._-]{1,64}$/
const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/
const APP_KEY = /^[a-z0-9_-]{1,32}$/
const HOST = /^[A-Za-z0-9._-]{1,253}$/
const IFACE = /^en[0-9]{1,2}$/

export const ACTION_CATALOG: ActionDef[] = [
  { key: 'disk_usage', label: 'Disk usage', category: 'Diagnostics', resultMode: 'wait',
    description: 'Per-volume disk space breakdown.', inputs: [] },
  { key: 'network_diagnostic', label: 'Network diagnostic', category: 'Diagnostics', resultMode: 'wait',
    description: 'Ping + route check to a host.', inputs: [
      { name: 'host', label: 'Host', kind: 'text', required: false, default: '8.8.8.8', placeholder: '8.8.8.8', pattern: HOST } ] },
  { key: 'flush_dns', label: 'Flush DNS', category: 'Diagnostics', resultMode: 'wait',
    description: 'Clear the DNS resolver cache.', inputs: [] },
  { key: 'restart_wifi', label: 'Restart Wi-Fi', category: 'Network', resultMode: 'wait',
    description: 'Cycle the wireless interface.', inputs: [
      { name: 'interface', label: 'Interface', kind: 'text', required: false, default: 'en0', placeholder: 'en0', pattern: IFACE, macOnly: true, help: 'macOS only; Windows uses the default adapter.' } ] },
  { key: 'reboot', label: 'Reboot', category: 'Power', resultMode: 'fire', destructive: true, rateLimit: '1 / hour',
    description: 'Restart the device. Disconnects it for ~30s.', inputs: [
      { name: 'delay', label: 'Delay (seconds)', kind: 'int', required: false, placeholder: '0', help: '0–3600. Blank = immediate.' } ] },
  { key: 'restart_service', label: 'Restart service', category: 'Power', resultMode: 'wait', destructive: true, rateLimit: '10 / hour',
    description: 'Restart a named OS service.', inputs: [
      { name: 'name', label: 'Service name', kind: 'text', required: true, placeholder: 'cups', pattern: SAFE_NAME } ] },
  { key: 'kill_process', label: 'Kill process', category: 'Processes', resultMode: 'wait', destructive: true, rateLimit: '60 / hour',
    description: 'Terminate a process by PID or name.', inputs: [
      { name: 'target', label: 'PID or process name', kind: 'pid-or-name', required: true, placeholder: '1234 or Safari', pattern: SAFE_NAME, help: 'All digits → treated as a PID; otherwise a process name.' } ] },
  { key: 'restart_app', label: 'Restart app', category: 'Apps', resultMode: 'wait',
    description: 'Quit and relaunch an app by display name.', inputs: [
      { name: 'app', label: 'App name', kind: 'app-display', required: true, placeholder: 'Google Chrome', pattern: APP_NAME } ] },
  { key: 'clear_app_cache', label: 'Clear app cache', category: 'Apps', resultMode: 'wait',
    description: "Clear a known app’s cache (curated list).", inputs: [
      { name: 'app', label: 'App', kind: 'app-key', required: true, pattern: APP_KEY } ] },
  { key: 'update_app', label: 'Update app', category: 'Apps', resultMode: 'wait',
    description: 'Update a known app via its package manager (curated list).', inputs: [
      { name: 'app', label: 'App', kind: 'app-key', required: true, pattern: APP_KEY } ] },
  { key: 'update_all', label: 'Update all apps', category: 'Apps', resultMode: 'fire',
    description: 'Update every outdated app on the device (excludes OS updates). Runs in the background.', inputs: [] },
  { key: 'empty_trash', label: 'Empty trash', category: 'Maintenance', resultMode: 'wait', destructive: true,
    description: 'Permanently empty the Trash / Recycle Bin.', inputs: [] },
  { key: 'clear_system_caches', label: 'Clear system caches', category: 'Maintenance', resultMode: 'wait',
    description: 'Clear OS-level caches.', inputs: [] },
  { key: 'reset_printing_system', label: 'Reset printing system', category: 'System', resultMode: 'wait', privileged: true,
    description: 'Reset the print spooler/subsystem. Needs admin.', inputs: [] },
  { key: 'restart_audio', label: 'Restart audio', category: 'System', resultMode: 'wait', privileged: true,
    description: 'Restart the audio service. Needs admin.', inputs: [] },
]
