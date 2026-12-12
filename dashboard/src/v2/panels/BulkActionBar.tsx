import { AnimatePresence, motion } from 'framer-motion'
import { Button } from '../ui/button'

type Props = {
  count: number
  busy: boolean
  onResolve: () => void
  onDelete: () => void
  onClear: () => void
}

export function BulkActionBar({ count, busy, onResolve, onDelete, onClear }: Props) {
  return (
    <AnimatePresence>
      {count > 0 && (
        <motion.div
          initial={{ y: -8, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -8, opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="flex items-center gap-3 px-4 py-2 rounded-md border border-accent/30 bg-accent/10 backdrop-blur-sm"
        >
          <span className="text-sm font-medium text-slate-200">
            {count} selected
          </span>
          <Button size="sm" variant="secondary" onClick={onClear} disabled={busy} className="ml-auto">
            Clear
          </Button>
          <Button size="sm" variant="destructive" onClick={onDelete} disabled={busy}>
            {busy ? 'Deleting…' : 'Delete'}
          </Button>
          <Button size="sm" onClick={onResolve} disabled={busy}>
            {busy ? 'Resolving…' : 'Resolve'}
          </Button>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
