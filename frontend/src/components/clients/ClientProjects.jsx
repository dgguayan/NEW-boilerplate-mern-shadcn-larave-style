import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { LoaderCircle, Plus, Search, Unlink } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { getProjects, updateProject } from "@/api/project.api"
import { fieldClass } from "@/components/admin/shared"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { fetchAllPages } from "@/lib/fetch-all-pages"
import { cn } from "@/lib/utils"
import { formatDate, label } from "./format.js"
import { ErrorNotice } from "./shared.jsx"
import { useLoad } from "./useLoad.js"

const statusTone = {
  active: "border-transparent bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  inactive: "border-transparent bg-muted text-muted-foreground",
  archived: "border-transparent bg-muted text-muted-foreground",
}

const isLate = (project, now = new Date()) => Boolean(project.dueDate) && !project.completedAt && new Date(project.dueDate) < now

/** Every project in the workspace that this person can see, for the picker. */
const loadProjects = () => fetchAllPages(async (page) => {
  const { data } = await getProjects({ page, limit: 1000 })
  return { items: data.data, pages: data.pagination?.pages }
})

function ProjectPicker({ client, linkedIds, onClose, onLinked }) {
  const [projects, setProjects] = useState(null)
  const [error, setError] = useState(null)
  const [query, setQuery] = useState("")
  const [busyId, setBusyId] = useState(null)

  useEffect(() => {
    let live = true
    loadProjects().then((items) => live && setProjects(items)).catch((err) => live && setError(errorMessage(err)))
    return () => { live = false }
  }, [])

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return (projects || []).filter((p) => !linkedIds.has(String(p._id)) && words.every((w) => `${p.title} ${p.code || ""} ${p.client || ""}`.toLowerCase().includes(w)))
  }, [projects, query, linkedIds])

  async function pick(project) {
    setBusyId(project._id)
    setError(null)
    try {
      await updateProject(project._id, { clientId: client._id })
      toast.success(`“${project.title}” linked to “${client.name}”`)
      onLinked()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busyId && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Link a project</DialogTitle>
          <DialogDescription>Choose a project to link to “{client.name}”. A project has one client, so linking moves it here.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input type="search" className={cn(fieldClass, "pl-8")} placeholder="Search by title, code or client" aria-label="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        </div>
        {error && <ErrorNotice message={error} />}
        {!projects && !error && <div className="grid gap-2" aria-busy="true"><Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-full" /></div>}
        {projects && (
          <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border" aria-label="Projects">
            {shown.map((p) => (
              <li key={p._id} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[p.code, p.client ? `Client: ${p.client}` : "No client"].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Button size="sm" variant="outline" disabled={Boolean(busyId)} onClick={() => pick(p)} aria-label={`Link ${p.title}`}>
                  {busyId === p._id && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Link
                </Button>
              </li>
            ))}
            {!shown.length && <li className="px-3 py-6 text-center text-sm text-muted-foreground">{projects.length ? "No projects match." : "There are no projects yet. Create one on the Projects page."}</li>}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={Boolean(busyId)}>Cancel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The Projects tab of a client profile. */
export function ClientProjects({ client, canEdit, onChanged }) {
  const [state, reload] = useLoad(() => clientsApi.listClientProjects(client._id).then((r) => r.data.data.items), [client._id])
  const [picking, setPicking] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const linkedIds = useMemo(() => new Set((state.value || []).map((p) => String(p._id))), [state.value])
  const changed = () => { reload(); onChanged?.() }

  async function unlink(project) {
    setBusyId(project._id)
    try {
      await updateProject(project._id, { clientId: null, client: "" })
      toast.success(`“${project.title}” unlinked`)
      changed()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="grid gap-3 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Projects done for this client.</p>
        {canEdit && <Button className="ml-auto" onClick={() => setPicking(true)}><Plus data-icon="inline-start" /> Link project</Button>}
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {!state.value && !state.error && <Skeleton className="h-24 w-full" />}
      {state.value?.length === 0 && <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">No projects linked yet. Link one here, or pick this client when you create a project.</p>}
      <ul className="grid gap-2">
        {state.value?.map((project) => {
          const used = project.budget > 0 ? Math.round((Number(project.spent || 0) / project.budget) * 100) : null
          return (
            <li key={project._id}>
              <Card className="py-3">
                <CardContent className="flex flex-wrap items-center gap-3 px-4">
                  <div className="min-w-0 flex-1">
                    <Link to={`/projects?project=${project._id}`} className="wrap-break-word font-medium underline-offset-4 hover:underline">{project.title}</Link>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {project.code && <span>{project.code}</span>}
                      <span>{label(project.priority)} priority</span>
                      {project.dueDate && <span className="tabular-nums">Due {formatDate(project.dueDate)}</span>}
                      {project.completedAt && <span className="tabular-nums">Completed {formatDate(project.completedAt)}</span>}
                      {used !== null && <span className="tabular-nums">{used}% of budget used</span>}
                    </p>
                  </div>
                  {isLate(project) && <Badge variant="outline" className="border-transparent bg-destructive/10 text-destructive">Late</Badge>}
                  <Badge variant="outline" className={statusTone[project.status]}>{label(project.status)}</Badge>
                  {canEdit && (
                    <Button variant="ghost" size="icon-sm" aria-label={`Unlink ${project.title}`} disabled={busyId === project._id} onClick={() => unlink(project)}>
                      {busyId === project._id ? <LoaderCircle className="animate-spin" /> : <Unlink />}
                    </Button>
                  )}
                </CardContent>
              </Card>
            </li>
          )
        })}
      </ul>
      {picking && <ProjectPicker client={client} linkedIds={linkedIds} onClose={() => setPicking(false)} onLinked={changed} />}
    </div>
  )
}
