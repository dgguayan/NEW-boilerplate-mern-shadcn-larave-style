import { useId, useMemo, useState } from "react"
import { LoaderCircle, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/hooks/useAuth"
import { cn } from "@/lib/utils"
import { dueState, formatDate, fromDateInput, label, options, PRIORITIES, toDateInput } from "./format.js"
import { ErrorNotice, Field } from "./shared.jsx"
import { useLoad } from "./useLoad.js"

const priorityOptions = options(PRIORITIES)
const statusFilters = [{ value: "open", title: "Open" }, { value: "done", title: "Done" }, { value: "", title: "All" }]
const priorityTone = { high: "border-transparent bg-destructive/10 text-destructive", medium: "", low: "text-muted-foreground" }

function TaskDialog({ clientId, task, members, onClose, onSaved }) {
  const editing = Boolean(task)
  const formId = useId()
  const [values, setValues] = useState({
    title: task?.title || "", dueAt: toDateInput(task?.dueAt), assigneeId: task?.assigneeId ? String(task.assigneeId) : "", priority: task?.priority || "medium",
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (name) => (event) => setValues((old) => ({ ...old, [name]: event.target.value }))

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const data = { title: values.title, priority: values.priority, dueAt: fromDateInput(values.dueAt), assigneeId: values.assigneeId || null }
    try {
      if (editing) await clientsApi.updateTask(clientId, task._id, data)
      else await clientsApi.addTask(clientId, data)
      toast.success(editing ? "Task saved" : `“${values.title}” added`)
      onSaved()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit task" : "Add task"}</DialogTitle>
          <DialogDescription>A follow-up for this client. Assigned teammates are notified.</DialogDescription>
        </DialogHeader>
        <form id={formId} className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
          <Field label="Title" className="sm:col-span-2">{(id) => <input id={id} className={fieldClass} required maxLength={200} value={values.title} onChange={set("title")} />}</Field>
          <Field label="Due date">{(id) => <input id={id} type="date" className={cn(fieldClass, "tabular-nums")} value={values.dueAt} onChange={set("dueAt")} />}</Field>
          <Field label="Priority">
            {(id) => (
              <select id={id} className={fieldClass} value={values.priority} onChange={set("priority")}>
                {priorityOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            )}
          </Field>
          <Field label="Assignee" className="sm:col-span-2">
            {(id) => (
              <select id={id} className={fieldClass} value={values.assigneeId} onChange={set("assigneeId")}>
                <option value="">Unassigned</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            )}
          </Field>
          {error && <div className="sm:col-span-2"><ErrorNotice message={error} /></div>}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{editing ? "Save changes" : "Add task"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ClientTasks({ client, canEdit, members, onChanged }) {
  const { user } = useAuth()
  const [status, setStatus] = useState("open")
  const [state, reload] = useLoad(() => clientsApi.listTasks(client._id, status).then((r) => r.data.data.items), [client._id, status])
  const [dialog, setDialog] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const names = useMemo(() => new Map(members.map((m) => [String(m.id), m.name])), [members])
  const changed = () => { reload(); onChanged?.() }

  async function run(action, success) {
    try {
      await action()
      if (success) toast.success(success)
      changed()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const mayChange = (task) => canEdit || String(task.createdBy) === String(user?.id)

  return (
    <div className="grid gap-3 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Task list" className="flex gap-1">
          {statusFilters.map((f) => (
            <Button key={f.title} size="sm" variant={status === f.value ? "secondary" : "ghost"} aria-pressed={status === f.value} onClick={() => setStatus(f.value)}>{f.title}</Button>
          ))}
        </div>
        <Button className="ml-auto" onClick={() => setDialog({})}><Plus data-icon="inline-start" /> Add task</Button>
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {!state.value && !state.error && <Skeleton className="h-24 w-full" />}
      {state.value?.length === 0 && (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          {status === "done" ? "No finished tasks yet." : status === "open" ? "No open tasks. Add a follow-up so nothing slips." : "No tasks yet."}
        </p>
      )}
      <ul className="grid gap-2">
        {state.value?.map((task) => {
          const due = dueState(task)
          const assignee = task.assigneeId && names.get(String(task.assigneeId))
          const mayToggle = mayChange(task) || String(task.assigneeId) === String(user?.id)
          return (
            <li key={task._id}>
              <Card className="py-3">
                <CardContent className="flex items-center gap-3 px-4">
                  <Checkbox checked={Boolean(task.doneAt)} disabled={!mayToggle} aria-label={task.doneAt ? `Reopen “${task.title}”` : `Mark “${task.title}” done`}
                    onCheckedChange={(checked) => run(() => clientsApi.updateTask(client._id, task._id, { done: checked === true }), checked === true ? "Task done" : "Task reopened")} />
                  <div className="min-w-0 flex-1">
                    <p className={cn("wrap-break-word", task.doneAt && "text-muted-foreground line-through")}>{task.title}</p>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {task.dueAt && <span className={cn("tabular-nums", due === "overdue" && "font-medium text-destructive")}>Due {formatDate(task.dueAt)}{due === "overdue" && " · Overdue"}{due === "today" && " · Today"}</span>}
                      {task.doneAt && <span className="tabular-nums">Done {formatDate(task.doneAt)}</span>}
                      <span>{assignee ? `Assigned to ${assignee}` : "Unassigned"}</span>
                    </p>
                  </div>
                  <Badge variant="outline" className={priorityTone[task.priority]}>{label(task.priority)}</Badge>
                  {mayChange(task) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${task.title}`}><MoreHorizontal /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setDialog(task)}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({
                          title: `Delete “${task.title}”?`, description: "The task is removed. This can’t be undone.", action: "Delete task", destructive: true,
                          onConfirm: () => run(() => clientsApi.deleteTask(client._id, task._id), "Task deleted"),
                        })}><Trash2 aria-hidden="true" /> Delete</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </CardContent>
              </Card>
            </li>
          )
        })}
      </ul>
      {dialog && <TaskDialog clientId={client._id} task={dialog._id ? dialog : null} members={members} onClose={() => setDialog(null)} onSaved={changed} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
