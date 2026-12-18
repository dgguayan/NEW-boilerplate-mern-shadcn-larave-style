import { OpenReport } from "../OpenReport.jsx"
import { useReportScope } from "../params.js"
import { SavedList } from "../SavedList.jsx"

/** Saved reports: the list, or one report open when the address has `report=<id>`. */
export function SavedTab() {
  const scope = useReportScope()
  const id = scope.params.report
  return id ? <OpenReport id={id} /> : <SavedList onOpen={(next) => scope.setParams({ report: next })} />
}
