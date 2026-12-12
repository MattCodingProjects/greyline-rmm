import { useAuth } from '../providers/AuthProvider'
import { MfaEnrollment } from './MfaEnrollment'

// Full-screen, non-dismissable gate shown to an admin/operator who has not yet
// enrolled MFA. The only escape other than enrolling is signing out.
export function ForcedMfaEnrollment() {
  const { refreshUser, signOut } = useAuth()
  return (
    <div className="glow-bg min-h-screen flex items-center justify-center px-4 text-slate-200">
      <div className="w-full max-w-md rounded-lg border border-white/10 bg-brand-panel/80 backdrop-blur-sm p-6">
        <h1 className="text-sm font-medium text-slate-300 mb-1">Two-factor authentication required</h1>
        <p className="text-xs text-slate-500 mb-5">
          Your account can control customer devices, so MFA is mandatory. Set it up to continue.
        </p>
        <MfaEnrollment onEnrolled={refreshUser} />
        <button type="button" onClick={signOut}
          className="mt-6 text-[10px] font-bold tracking-wider text-slate-500 hover:text-white border border-white/10 rounded px-2 py-1 transition-colors">
          SIGN OUT
        </button>
      </div>
    </div>
  )
}
