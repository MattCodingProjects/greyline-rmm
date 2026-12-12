export const theme = {
  // deprecated: no direct consumers found (`grep -rn "theme.glow" src/`); kept as
  // aliases re-pointed at the new accent palette so nothing breaks if that changes.
  glow: {
    blue: '#5d69dd',
    purple: '#707ceb',
  },
  severity: {
    crit: '#ff6369',
    warn: '#f0b150',
    ok:   '#3dd68c',
    idle: '#84878e',
  },
  // alert cap retained in the FleetProvider store
  alertCap: 200,
  // disconnect grace period before showing the "reconnecting" banner
  disconnectBannerDelayMs: 5_000,
} as const

export type Severity = keyof typeof theme.severity
