import { useNavigate } from "react-router-dom"
import { toast } from "sonner"

import { createSaved } from "@/api/reports.api"
import { PinDialog } from "./PinDialog.jsx"
import { SaveReportDialog } from "./SaveReportDialog.jsx"

/**
 * The dialogs behind a card's "Save as report" and "Pin to dashboard". `saved` is the card's own query as a saved config
 * (`{ config, chart }`); a card that is itself a saved report passes `savedId`, and is pinned by reference.
 */
export function CardFlows({ flow, onClose, title, description, saved, savedId, viewChart, money }) {
  const navigate = useNavigate()
  if (flow === "pin") {
    const chart = saved?.chart || (viewChart === "number" ? "kpi" : viewChart)
    const label = String(title).slice(0, 80)
    return <PinDialog widget={savedId ? { savedReportId: savedId, chart, title: label } : { config: saved.config, chart, title: label }} onClose={onClose} />
  }
  return (
    <SaveReportDialog
      heading="Save as report"
      description="Saves this card’s query, range and filters. You can change it in the builder afterwards."
      initial={{ name: String(title).slice(0, 80), description: String(description || "").slice(0, 300) }}
      money={money}
      onClose={onClose}
      onSubmit={async (values) => {
        const item = await createSaved({ ...values, config: saved.config, chart: saved.chart })
        toast.success(`Saved “${item.name}”`, { action: { label: "Open", onClick: () => navigate(`/reports?tab=saved&report=${item.id}`) } })
      }}
    />
  )
}
