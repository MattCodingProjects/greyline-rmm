import { SecurityPostureCards } from '../panels/SecurityPostureCards'
import { SecurityAlertsList } from '../panels/SecurityAlertsList'
import { KillSwitchPanel } from '../panels/KillSwitchPanel'
import { AuditChainPanel } from '../panels/AuditChainPanel'
import { EnrollmentCodesPanel } from '../panels/EnrollmentCodesPanel'
import { DecommissionsPanel } from '../panels/DecommissionsPanel'

export function SecurityView() {
  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <h1 className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Security</h1>
      <KillSwitchPanel />
      <AuditChainPanel />
      <SecurityPostureCards />
      <EnrollmentCodesPanel />
      <DecommissionsPanel />
      <SecurityAlertsList />
    </div>
  )
}
