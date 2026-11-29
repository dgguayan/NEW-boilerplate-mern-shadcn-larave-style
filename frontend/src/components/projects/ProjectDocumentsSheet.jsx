import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { FilePlus2, X } from "lucide-react"
import { toast } from "sonner"

import * as docsApi from "@/api/documents.api"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { DocumentPicker } from "@/components/documents/DocumentPicker"
import { formatFileSize, plural, typeMeta } from "@/components/documents/lib"
import { ItemIcon } from "@/components/documents/Thumb"

/** Library documents attached to a project: open them, attach more, or remove them. */
export function ProjectDocumentsSheet({ project, onClose }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [picking, setPicking] = useState(false)
  const [reload, setReload] = useState(0)
  const id = project?._id

  useEffect(() => {
    if (!id) return undefined
    let live = true
    setError(null)
    docsApi
      .forProject(id)
      .then((res) => live && setData(res.data.data))
      .catch((err) => live && setError(docsApi.errorMessage(err, "Couldn’t load the documents.")))
    return () => {
      live = false
    }
  }, [id, reload])

  useEffect(() => {
    if (!id) setData(null)
  }, [id])

  const attach = async (items) => {
    const results = await Promise.allSettled(items.map((i) => docsApi.linkProject(i._id, id)))
    const failed = results.filter((r) => r.status === "rejected")
    const ok = results.length - failed.length
    const attached = items.filter((_, i) => results[i].status === "fulfilled")
    setData((d) => d && { ...d, items: [...d.items, ...attached] })
    if (ok) toast.success(`${plural(ok, "document")} attached`)
    if (failed.length) toast.error(`${plural(failed.length, "document")} couldn’t be attached: ${docsApi.errorMessage(failed[0].reason)}`)
    setReload((n) => n + 1)
  }

  const detach = async (item) => {
    try {
      await docsApi.unlinkProject(item._id, id)
      toast.success(`“${item.name}” removed from the project`)
      setReload((n) => n + 1)
    } catch (err) {
      toast.error(docsApi.errorMessage(err, "Couldn’t remove it."))
    }
  }

  const canEdit = data?.project.canEdit
  return (
    <Sheet open={Boolean(project)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-md data-[side=right]:sm:max-w-md">
        <SheetHeader className="border-b p-4 pr-12">
          <SheetTitle className="truncate">Documents · {project?.title}</SheetTitle>
          <SheetDescription>Files from the document library attached to this project.</SheetDescription>
        </SheetHeader>
        <div className="grid gap-3 p-4">
          {canEdit && (
            <Button className="w-fit" onClick={() => setPicking(true)}>
              <FilePlus2 data-icon="inline-start" />
              Attach documents
            </Button>
          )}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : !data ? (
            <div className="grid gap-2" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : data.items.length ? (
            <ul className="divide-y rounded-lg border" aria-label="Attached documents">
              {data.items.map((item) => (
                <li key={item._id} className="flex items-center gap-3 px-3 py-2">
                  <ItemIcon item={item} />
                  <span className="min-w-0 flex-1">
                    <Link to={`/documents?doc=${item._id}`} className="block truncate text-sm font-medium underline-offset-4 hover:underline">
                      {item.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground">
                      {typeMeta(item.type).label} · {formatFileSize(item.size)}
                    </span>
                  </span>
                  {canEdit && (
                    <Button size="icon-sm" variant="ghost" aria-label={`Remove ${item.name} from the project`} onClick={() => detach(item)}>
                      <X />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">No documents attached yet.</p>
          )}
          <p className="text-xs text-muted-foreground">Each person sees only the attached documents they can open in the library.</p>
        </div>
        <DocumentPicker
          open={picking}
          onClose={() => setPicking(false)}
          onPick={attach}
          title={`Attach documents to ${project?.title || "the project"}`}
          exclude={(data?.items || []).map((i) => i._id)}
        />
      </SheetContent>
    </Sheet>
  )
}
