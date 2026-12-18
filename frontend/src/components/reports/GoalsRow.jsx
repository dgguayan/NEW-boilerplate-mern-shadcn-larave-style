import { useCallback, useEffect, useState } from "react"
import { Plus } from "lucide-react"
import { toast } from "sonner"

import { deleteGoal, errorMessage, listGoals, wasCancelled } from "@/api/reports.api"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/hooks/useAuth"
import { GoalCard } from "./GoalCard.jsx"
import { GoalDialog } from "./GoalDialog.jsx"
import { canCreateGoals, showGoalsRow } from "./goalView.js"
import { useReportScope } from "./params.js"
import { usePeople } from "./usePeople.js"

/** The goals on the Overview tab. Hidden when there are none and this person can't make one. */
export function GoalsRow() {
  const scope = useReportScope()
  const { user } = useAuth()
  const people = usePeople()
  const [state, setState] = useState({})
  const [version, setVersion] = useState(0)
  const [dialog, setDialog] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const reload = useCallback(() => setVersion((v) => v + 1), [])
  const canCreate = canCreateGoals(user?.role)

  useEffect(() => {
    const controller = new AbortController()
    listGoals({ signal: controller.signal })
      .then((items) => setState({ items }))
      .catch((err) => { if (!wasCancelled(err)) setState((old) => ({ items: old.items, error: errorMessage(err, "Couldn’t load goals.") })) })
    return () => controller.abort()
  }, [version])

  const ask = (goal) => setConfirm({
    title: `Delete “${goal.name}”?`, description: "The goal is removed for everyone who can see it. The figures it measured are not affected.", action: "Delete goal", destructive: true,
    onConfirm: async () => {
      try { await deleteGoal(goal.id); toast.success("Goal deleted"); reload() } catch (err) { toast.error(errorMessage(err, "Couldn’t delete this goal.")) }
    },
  })

  if (!state.error && !showGoalsRow(state.items || null, user?.role)) return null
  return (
    <section aria-label="Goals" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Goals</h2>
          <p className="text-xs text-muted-foreground">Each goal is measured over its own period, whatever range is chosen above.</p>
        </div>
        {canCreate && <Button size="sm" variant="outline" onClick={() => setDialog({})}><Plus data-icon="inline-start" /> New goal</Button>}
      </div>
      {state.error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{state.error}</span>
          <Button size="sm" variant="outline" onClick={reload}>Retry</Button>
        </div>
      )}
      {!state.items && !state.error && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true"><Skeleton className="h-36" /><Skeleton className="h-36" /><Skeleton className="h-36" /></div>}
      {state.items?.length === 0 && <p className="rounded-xl border border-dashed py-6 text-center text-sm text-muted-foreground">No goals yet. Choose New goal to set a target for a number you care about.</p>}
      {state.items?.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {state.items.map((item) => <GoalCard key={item.goal.id} item={item} zone={scope.zone} onEdit={(goal) => setDialog({ goal })} onDelete={ask} />)}
        </div>
      )}
      {dialog && <GoalDialog goal={dialog.goal} catalog={scope.catalog} people={people} zone={scope.zone} onClose={() => setDialog(null)} onSaved={reload} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </section>
  )
}
