import { useEffect, type ReactNode } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../providers/AuthProvider'
import { Spinner } from '../primitives/Spinner'
import { mfaRequiredForRole } from '../auth/mfaPolicy'
import { ForcedMfaEnrollment } from '../auth/ForcedMfaEnrollment'

export function AuthGate({ children }: { children: ReactNode }) {
  const { user, authChecked } = useAuth()
  const navigate = useNavigate()
  const loc = useLocation()

  useEffect(() => {
    if (!authChecked) return
    if (!user) {
      navigate('/login', { replace: true, state: { from: loc.pathname + loc.search } })
    }
  }, [user, authChecked, navigate, loc.pathname, loc.search])

  if (!authChecked) {
    return (
      <div className="flex items-center justify-center h-screen">
        <Spinner label="Loading…" />
      </div>
    )
  }
  if (!user) return null
  if (mfaRequiredForRole(user.role) && !user.mfaEnabled) {
    return <ForcedMfaEnrollment />
  }
  return <>{children}</>
}
