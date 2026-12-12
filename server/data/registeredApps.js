//
// Curated app list for parameterized actions (clear_app_cache, update_app).
// CANONICAL SOURCE: client-agent/app_registry.py (the `_R` dict). This is a
// hand-mirrored {key,name} projection for the dashboard's app picker — keep the
// keys in sync if app_registry.py changes (keys must match APP_KEY ^[a-z0-9_-]{1,32}$).
module.exports = [
  { key: 'chrome',   name: 'Google Chrome' },
  { key: 'firefox',  name: 'Firefox' },
  { key: 'edge',     name: 'Microsoft Edge' },
  { key: 'teams',    name: 'Microsoft Teams' },
  { key: 'outlook',  name: 'Microsoft Outlook' },
  { key: 'slack',    name: 'Slack' },
  { key: 'zoom',     name: 'Zoom' },
  { key: 'onedrive', name: 'OneDrive' },
];
