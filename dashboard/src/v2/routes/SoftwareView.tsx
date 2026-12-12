import { useState } from 'react'
import { SoftwareToolbar } from '../panels/SoftwareToolbar'
import { SoftwareAggregateTable } from '../panels/SoftwareAggregateTable'

export function SoftwareView() {
  const [q, setQ] = useState('')
  const [onlyOutdated, setOnlyOutdated] = useState(false)

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <h1 className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Software</h1>

      <SoftwareToolbar
        q={q}
        onChangeQ={setQ}
        onlyOutdated={onlyOutdated}
        onToggleOnlyOutdated={() => setOnlyOutdated(v => !v)}
      />

      <SoftwareAggregateTable q={q} onlyOutdated={onlyOutdated} />
    </div>
  )
}
