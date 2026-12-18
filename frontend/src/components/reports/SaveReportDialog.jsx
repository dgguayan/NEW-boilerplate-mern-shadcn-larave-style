import { useEffect, useId, useState } from "react"
import { LoaderCircle } from "lucide-react"

import { errorMessage } from "@/api/reports.api"
import { readTeamDirectory } from "@/api/teams.api"
import { fieldClass } from "@/components/admin/shared"
import { ErrorNotice, Field } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { visibilityNote } from "./builder.js"

const VISIBILITY = [
  { value: "private", label: "Private (only me)" },
  { value: "team", label: "A team" },
  { value: "tenant", label: "Everyone in the workspace" },
]

/**
 * Name, description and who sees a saved report. `onSubmit(values)` saves and resolves when done; the dialog closes then.
 * `values` is `{ name, description, visibility, teamId }`. Teams are the ones this person belongs to (every team for administrators).
 */
export function SaveReportDialog({ heading, description, submitLabel = "Save report", initial, money = false, withDescription = true, failure = "Couldn’t save this report.", onClose, onSubmit }) {
  const formId = useId()
  const [values, setValues] = useState({ name: initial?.name || "", description: initial?.description || "", visibility: initial?.visibility || "private", teamId: initial?.teamId || "" })
  const [teams, setTeams] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const set = (key) => (event) => setValues((old) => ({ ...old, [key]: event.target.value }))

  useEffect(() => {
    const controller = new AbortController()
    readTeamDirectory(false, controller.signal)
      .then((data) => setTeams(data.items.map((team) => ({ id: String(team._id || team.id), name: team.name }))))
      .catch(() => !controller.signal.aborted && setTeams([]))
    return () => controller.abort()
  }, [])

  const team = (teams || []).find((t) => t.id === values.teamId)
  const noTeams = teams && teams.length === 0

  async function submit(event) {
    event.preventDefault()
    if (values.visibility === "team" && !values.teamId) {
      setError("Pick a team to share with.")
      return
    }
    setBusy(true)
    setError("")
    try {
      await onSubmit({ name: values.name.trim(), description: values.description.trim(), visibility: values.visibility, teamId: values.visibility === "team" ? values.teamId : null })
      onClose()
    } catch (err) {
      setError(errorMessage(err, failure))
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
          <DialogDescription>{description || "Saved reports keep this query. They run again each time you open them."}</DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={submit} className="grid gap-3">
          <Field label="Name">
            {(id) => <input id={id} className={fieldClass} value={values.name} onChange={set("name")} required maxLength={80} autoFocus />}
          </Field>
          {withDescription && (
            <Field label="Description (optional)">
              {(id) => <textarea id={id} rows={2} maxLength={300} className={cn(fieldClass, "h-auto py-2")} value={values.description} onChange={set("description")} />}
            </Field>
          )}
          <Field label="Who can see it" hint={visibilityNote(values.visibility, { teamName: team?.name, money })}>
            {(id) => (
              <select id={id} className={fieldClass} value={values.visibility} onChange={set("visibility")}>
                {VISIBILITY.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            )}
          </Field>
          {values.visibility === "team" && (
            <Field label="Team" hint={noTeams ? "You aren’t on a team yet, so there is no team to share with." : undefined}>
              {(id) => (
                <select id={id} className={fieldClass} value={values.teamId} onChange={set("teamId")} required disabled={!teams || noTeams}>
                  <option value="">{teams ? "Choose a team" : "Loading teams…"}</option>
                  {(teams || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              )}
            </Field>
          )}
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy || !values.name.trim()}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
