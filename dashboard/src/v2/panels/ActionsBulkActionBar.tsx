import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Button } from '../ui/button'

type Props = {
  count: number
  busy: boolean
  onDelete: () => void
  onClear: () => void
}

export function ActionsBulkActionBar({ count, busy, onDelete, onClear }: Props) {
  const [confirming, setConfirming] = useState(false)

  return (
    <AnimatePresence>
      {count > 0 ? (
        <motion.div
          initial={{ y: -8, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -8, opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="flex items-center gap-3 px-4 py-2 rounded-md border border-accent/30 bg-accent/10 backdrop-blur-sm"
        >
          <span className="text-sm font-medium text-slate-200">{count} selected</span>

          {confirming ? (
            <>
              <span className="text-xs text-slate-400">
                Delete {count} {count === 1 ? 'action' : 'actions'}? This can't be undone.
              </span>
              <Button size="sm" variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>
                Cancel
              </Button>
              <Button size="sm" variant="destructive-solid" onClick={onDelete} disabled={busy}>
                {busy ? 'Deleting…' : 'Confirm'}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="secondary" onClick={onClear} disabled={busy} className="ml-auto">
                Clear
              </Button>
              <Button size="sm" variant="destructive" onClick={() => setConfirming(true)} disabled={busy}>
                Delete from log
              </Button>
            </>
          )}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
