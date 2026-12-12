import { Link } from 'react-router-dom'
import { AppShell } from '../shell/AppShell'

export function NotFound() {
  return (
    <AppShell>
      <div className="max-w-md mx-auto mt-20 text-center text-slate-400">
        <div className="text-3xl font-semibold grad-text">404</div>
        <p className="mt-3 text-sm">That page doesn't exist.</p>
        <Link to="/" className="inline-block mt-6 underline text-accent-light">
          Back to home
        </Link>
      </div>
    </AppShell>
  )
}
