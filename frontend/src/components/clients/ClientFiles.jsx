import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { LoaderCircle, Paperclip, Unlink } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import * as docsApi from "@/api/documents.api"
import { errorMessage } from "@/api/clients.api"
import { DocumentPicker } from "@/components/documents/DocumentPicker"
import { formatFileSize, plural, typeMeta } from "@/components/documents/lib"
import { ItemIcon } from "@/components/documents/Thumb"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { formatDate } from "./format.js"
import { ErrorNotice } from "./shared.jsx"
import { useLoad } from "./useLoad.js"

/** The Files tab of a client profile: library documents attached to this client. */
export function ClientFiles({ client, canEdit }) {
  const [state, reload] = useLoad(() => clientsApi.listClientDocuments(client._id).then((r) => r.data.data.items), [client._id])
  const [picking, setPicking] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const attached = useMemo(() => (state.value || []).map((i) => i._id), [state.value])

  // Linking needs edit rights on the document itself; a refusal is shown, the rest still go through.
  async function attach(items) {
    const results = await Promise.allSettled(items.map((item) => docsApi.linkClient(item._id, client._id)))
    const failed = results.map((r, i) => (r.status === "rejected" ? { item: items[i], reason: r.reason } : null)).filter(Boolean)
    const ok = items.length - failed.length
    if (ok) toast.success(`${plural(ok, "document")} attached to “${client.name}”`)
    for (const { item, reason } of failed) {
      toast.error(reason?.response?.status === 403 ? `You can’t attach “${item.name}” because you can’t edit it.` : `“${item.name}”: ${errorMessage(reason)}`)
    }
    reload()
  }

  async function detach(item) {
    setBusyId(item._id)
    try {
      await docsApi.unlinkClient(item._id, client._id)
      toast.success(`“${item.name}” detached`)
      reload()
    } catch (err) {
      toast.error(err.response?.status === 403 ? `You can’t detach “${item.name}” because you can’t edit it.` : errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="grid gap-3 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Documents from the library that belong to this client. You see only the ones you can open.</p>
        {canEdit && <Button className="ml-auto" onClick={() => setPicking(true)}><Paperclip data-icon="inline-start" /> Attach file</Button>}
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {!state.value && !state.error && <Skeleton className="h-24 w-full" />}
      {state.value?.length === 0 && <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">No files attached yet. Attach contracts, proposals, and briefs from the document library.</p>}
      <ul className="grid gap-2">
        {state.value?.map((item) => (
          <li key={item._id}>
            <Card className="py-3">
              <CardContent className="flex items-center gap-3 px-4">
                <ItemIcon item={item} />
                <div className="min-w-0 flex-1">
                  <Link to={`/documents?doc=${item._id}`} className="block truncate font-medium underline-offset-4 hover:underline">{item.name}</Link>
                  <p className="truncate text-xs text-muted-foreground tabular-nums">
                    {typeMeta(item.type).label} · {formatFileSize(item.size)} · Updated {formatDate(item.updatedAt)}
                  </p>
                </div>
                {canEdit && item.canEdit && (
                  <Button variant="ghost" size="icon-sm" aria-label={`Detach ${item.name}`} disabled={busyId === item._id} onClick={() => detach(item)}>
                    {busyId === item._id ? <LoaderCircle className="animate-spin" /> : <Unlink />}
                  </Button>
                )}
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      <DocumentPicker open={picking} onClose={() => setPicking(false)} onPick={attach} title={`Attach files to “${client.name}”`}
        description="Documents you can see in the library. You can attach the ones you can edit." exclude={attached} />
    </div>
  )
}
