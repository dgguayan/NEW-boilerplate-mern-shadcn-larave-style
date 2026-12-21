import { AutomationsPanel } from "../AutomationsPanel.jsx"
import { OpenReport } from "../OpenReport.jsx"
import { useReportScope } from "../params.js"
import { SavedList } from "../SavedList.jsx"

/** Saved reports: the list with the automations under it, or one report open when the address has `report=<id>`. */
export function SavedTab() {
  const scope = useReportScope()
  const id = scope.params.report
  if (id) return <OpenReport id={id} />
  return (
    <div className="grid gap-6">
      <SavedList onOpen={(next) => scope.openReport(next)} />
      <AutomationsPanel />
    </div>
  )
}
