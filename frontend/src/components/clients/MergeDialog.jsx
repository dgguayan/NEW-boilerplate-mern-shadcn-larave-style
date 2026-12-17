import { useEffect, useMemo, useState } from "react"
import { LoaderCircle, Search } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { ErrorNotice, StatusBadge } from "./shared.jsx"

const MOVES = ["Contacts, activity, and tasks", "Deals and invoices", "Linked projects, files, and events", "Tags and any details the other client is missing"]

/** Merge a duplicate into another client: pick the client to keep, check what moves, confirm. */
export function MergeDialog({ client, onClose, onMerged }) {
  const [clients, setClients] = useState(null)
  const [error, setError] = useState(null)
  const [query, setQuery] = useState("")
  const [target, setTarget] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    clientsApi.listClients().then((res) => live && setClients(res.data.data.items)).catch((err) => live && setError(errorMessage(err)))
    return () => { live = false }
  }, [])

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return (clients || []).filter((c) => c._id !== client._id && words.every((w) => `${c.name} ${c.website || ""}`.toLowerCase().includes(w)))
  }, [clients, client._id, query])

  async function merge() {
    setBusy(true)
    setError(null)
    try {
      const { data } = await clientsApi.mergeClient(client._id, target._id)
      toast.success(`“${client.name}” merged into “${target.name}”`)
      onMerged(data.data.client)
    } catch (err) {
      setError(errorMessage(err))
      setConfirming(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{confirming ? `Merge “${client.name}” into “${target.name}”?` : `Merge “${client.name}”`}</DialogTitle>
          <DialogDescription>
            {confirming
              ? `“${client.name}” is removed for good and can’t be restored. Everything it has moves to “${target.name}”.`
              : `Choose the client to keep. Everything “${client.name}” has moves to that client.`}
          </DialogDescription>
        </DialogHeader>
        {error && <ErrorNotice message={error} />}
        {!confirming ? (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input type="search" className={cn(fieldClass, "pl-8")} placeholder="Search for the client to keep" aria-label="Search clients" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
            </div>
            {!clients && !error && <div className="grid gap-2" aria-busy="true"><Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-full" /><Skeleton className="h-11 w-full" /></div>}
            {clients && (
              <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border" aria-label="Clients">
                {shown.map((c) => (
                  <li key={c._id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/50">
                      <input type="radio" name="merge-target" className="size-4 accent-primary" checked={target?._id === c._id} onChange={() => setTarget(c)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{c.name}</span>
                        {c.website && <span className="block truncate text-xs text-muted-foreground">{c.website}</span>}
                      </span>
                      <StatusBadge value={c.status} />
                    </label>
                  </li>
                ))}
                {!shown.length && <li className="px-3 py-6 text-center text-sm text-muted-foreground">No clients match.</li>}
              </ul>
            )}
            <div className="text-sm">
              <p className="font-medium">What moves to {target ? `“${target.name}”` : "the client you keep"}</p>
              <ul className="mt-1 list-disc pl-5 text-muted-foreground">{MOVES.map((m) => <li key={m}>{m}</li>)}</ul>
            </div>
          </>
        ) : (
          <ul className="list-disc pl-5 text-sm text-muted-foreground">{MOVES.map((m) => <li key={m}>{m}</li>)}</ul>
        )}
        <DialogFooter>
          {confirming ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => setConfirming(false)}>Back</Button>
              <Button variant="destructive" disabled={busy} autoFocus onClick={merge}>
                {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Merge clients
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button variant="destructive" disabled={!target} onClick={() => setConfirming(true)}>Continue</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
