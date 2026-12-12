import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import socket from '../../socket'
import { me as fetchMe, logout as apiLogout } from '../../auth'
import { mfaRequiredForRole } from '../auth/mfaPolicy'

type AuthUser = { email?: string; name?: string; role?: string; mfaEnabled?: boolean } | null

type AuthContextValue = {
  user: AuthUser
  authChecked: boolean
  signIn: (u: AuthUser) => void
  signOut: () => Promise<void>
  refreshUser: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser>(null)
  const [authChecked, setAuthChecked] = useState(false)

  useEffect(() => {
    fetchMe()
      .then((u: AuthUser) => {
        setUser(u)
        setAuthChecked(true)
      })
      .catch(() => setAuthChecked(true))

    const onUnauth = () => {
      setUser(null)
      socket.disconnect()
    }
    window.addEventListener('auth:unauthenticated', onUnauth)
    return () => window.removeEventListener('auth:unauthenticated', onUnauth)
  }, [])

  useEffect(() => {
    const needsMfa = !!user && mfaRequiredForRole(user.role) && !user.mfaEnabled
    if (user && !needsMfa && !socket.connected) socket.connect()
  }, [user])

  const signIn = useCallback((u: AuthUser) => setUser(u), [])
  const signOut = useCallback(async () => {
    try { await apiLogout() } catch { /* ignore */ }
    setUser(null)
    socket.disconnect()
  }, [])
  const refreshUser = useCallback(async () => {
    const u = await fetchMe()
    if (!u) {
      // /me failed transiently right after a successful enrollment; the backend
      // state is already correct, so reload to recover rather than signing out.
      window.location.reload()
      return
    }
    setUser(u)
  }, [])

  return (
    <AuthContext.Provider value={{ user, authChecked, signIn, signOut, refreshUser }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}
