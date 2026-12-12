import { createContext, useContext, useEffect, useReducer, useRef, type ReactNode } from 'react'
import socket from '../../socket'
import { apiFetch } from '../../api'
import {
  fleetReducer,
  initialFleetState,
  type FleetState,
  type FleetAction,
  type Alert,
} from './fleetReducer'

type FleetContextValue = {
  state: FleetState
  dispatch: React.Dispatch<FleetAction>
}

const FleetContext = createContext<FleetContextValue | null>(null)

export function FleetProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(fleetReducer, initialFleetState)
  const notifiedRef = useRef<Set<string | number>>(new Set())

  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {})
    }
  }, [])

  useEffect(() => {
    apiFetch('/api/alerts')
      .then(r => r.json())
      .then((alerts: unknown) => Array.isArray(alerts) && dispatch({ type: 'alerts_replace', alerts }))
      .catch(() => {})

    apiFetch('/api/companies')
      .then(r => r.json())
      .then((companies: unknown) => Array.isArray(companies) && dispatch({ type: 'companies_replace', companies }))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const onConnect = () => dispatch({ type: 'connection_changed', connected: true })
    const onDisconnect = () => dispatch({ type: 'connection_changed', connected: false })
    const onClientList = (clients: unknown) => Array.isArray(clients) && dispatch({ type: 'client_list', clients })
    const onHealthUpdate = (payload: any) => dispatch({ type: 'health_update', payload })
    const onNewAlert = (alert: any) => {
      dispatch({ type: 'new_alert', alert })
      if (
        alert?.severity === 'CRITICAL' &&
        'Notification' in window &&
        Notification.permission === 'granted' &&
        !notifiedRef.current.has(alert.id)
      ) {
        notifiedRef.current.add(alert.id)
        new Notification(`CRITICAL — ${alert.clientName || 'Unknown device'}`, {
          body: (alert.type ?? '') + (alert.detail ? `\n${alert.detail}` : ''),
          icon: '/favicon.ico',
        })
      }
    }
    const onIncidentNew = (incident: any) => {
      if (
        incident?.severity === 'CRITICAL' &&
        'Notification' in window &&
        Notification.permission === 'granted' &&
        !notifiedRef.current.has(`incident:${incident.id}`)
      ) {
        notifiedRef.current.add(`incident:${incident.id}`)
        new Notification(`INCIDENT — ${incident.companyName || 'Unknown company'}`, {
          body: incident.title ?? '',
          icon: '/favicon.ico',
        })
      }
    }
    const onAlertUpdated = (alert: any) => dispatch({ type: 'alert_updated', alert })
    const onAlertDeleted = ({ id }: { id: Alert['id'] }) => dispatch({ type: 'alert_deleted', id })
    const onCompanyUpdated = (company: any) => dispatch({ type: 'company_updated', company })
    const onCompanyDeleted = ({ id }: { id: string }) => dispatch({ type: 'company_deleted', id })

    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('client_list', onClientList)
    socket.on('health_update', onHealthUpdate)
    socket.on('new_alert', onNewAlert)
    socket.on('incident_new', onIncidentNew)
    socket.on('alert_updated', onAlertUpdated)
    socket.on('alert_deleted', onAlertDeleted)
    socket.on('company_updated', onCompanyUpdated)
    socket.on('company_deleted', onCompanyDeleted)

    return () => {
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('client_list', onClientList)
      socket.off('health_update', onHealthUpdate)
      socket.off('new_alert', onNewAlert)
      socket.off('incident_new', onIncidentNew)
      socket.off('alert_updated', onAlertUpdated)
      socket.off('alert_deleted', onAlertDeleted)
      socket.off('company_updated', onCompanyUpdated)
      socket.off('company_deleted', onCompanyDeleted)
    }
  }, [])

  return (
    <FleetContext.Provider value={{ state, dispatch }}>
      {children}
    </FleetContext.Provider>
  )
}

export function useFleet(): FleetContextValue {
  const ctx = useContext(FleetContext)
  if (!ctx) throw new Error('useFleet must be used inside <FleetProvider>')
  return ctx
}
