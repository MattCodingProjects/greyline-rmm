export type ServerProfile = {
  isServer: boolean
  watchedServices: string[]
  eventLogScan: boolean
  rebootCheck: boolean
}

export type BackupRetention = {
  daily: number
  weekly: number
  monthly: number
}

export type BackupProfile = {
  enabled: boolean
  level: 'data'
  paths: string[]
  schedule: 'daily' | 'weekly' | 'monthly' | string
  retention: BackupRetention
  repoId?: string
}

export type BackupState = {
  lastStatus: 'ok' | 'failed' | string | null
  lastBackupAt: number | null
  lastResultAt: number | null
  lastError: string | null
}

export type Client = {
  id: string
  status?: 'online' | 'offline' | string
  companyId?: string
  ownerName?: string
  ownerPhone?: string
  serverProfile?: ServerProfile | null
  backupProfile?: BackupProfile | null
  backupState?: BackupState | null
  operatorEnforce?: boolean
  [k: string]: unknown
}

export type Alert = {
  id: number | string
  severity?: 'CRITICAL' | 'WARNING' | 'INFO' | string
  resolved?: boolean
  clientId?: string
  client_id?: string
  [k: string]: unknown
}

export type LiveMetric = {
  clientId: string
  cpu?: number
  ram?: number
  disk?: number
  [k: string]: unknown
}

export type Company = {
  id: string
  name?: string
  [k: string]: unknown
}

export type FleetState = {
  clients: Client[]
  alerts: Alert[]
  liveMetrics: Record<string, LiveMetric>
  companies: Company[]
  connected: boolean
}

export const initialFleetState: FleetState = {
  clients: [],
  alerts: [],
  liveMetrics: {},
  companies: [],
  connected: false,
}

export type FleetAction =
  | { type: 'client_list'; clients: Client[] }
  | { type: 'health_update'; payload: LiveMetric }
  | { type: 'new_alert'; alert: Alert }
  | { type: 'alert_updated'; alert: Alert }
  | { type: 'alert_deleted'; id: Alert['id'] }
  | { type: 'alerts_replace'; alerts: Alert[] }
  | { type: 'company_updated'; company: Company }
  | { type: 'company_deleted'; id: string }
  | { type: 'companies_replace'; companies: Company[] }
  | { type: 'connection_changed'; connected: boolean }

const ALERT_CAP = 200

export function fleetReducer(state: FleetState, action: FleetAction): FleetState {
  switch (action.type) {
    case 'client_list':
      return { ...state, clients: action.clients }

    case 'health_update':
      return {
        ...state,
        liveMetrics: { ...state.liveMetrics, [action.payload.clientId]: action.payload },
      }

    case 'new_alert': {
      const next = [action.alert, ...state.alerts]
      return { ...state, alerts: next.slice(0, ALERT_CAP) }
    }

    case 'alert_updated':
      return {
        ...state,
        alerts: state.alerts.map(a => (a.id === action.alert.id ? { ...a, ...action.alert } : a)),
      }

    case 'alert_deleted':
      return { ...state, alerts: state.alerts.filter(a => a.id !== action.id) }

    case 'alerts_replace':
      return { ...state, alerts: action.alerts.slice(0, ALERT_CAP) }

    case 'company_updated': {
      const exists = state.companies.some(c => c.id === action.company.id)
      const next = exists
        ? state.companies.map(c => (c.id === action.company.id ? { ...c, ...action.company } : c))
        : [...state.companies, action.company]
      return { ...state, companies: next }
    }

    case 'company_deleted':
      return { ...state, companies: state.companies.filter(c => c.id !== action.id) }

    case 'companies_replace':
      return { ...state, companies: action.companies }

    case 'connection_changed':
      return { ...state, connected: action.connected }

    default:
      return state
  }
}
