import { useEffect, useId, useRef, useState } from "react"
import { Check, Copy, LoaderCircle, TriangleAlert } from "lucide-react"
import { toast } from "sonner"

import { createShareLink, errorMessage, getDashboard, getSaved } from "@/api/reports.api"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { announceAutomationsChanged, formatInZone, holdsMoney, UNKNOWN_OUTCOME, unknownOutcome, SHARE_DAYS, SHARE_WARNING, shareBody, shareNotes, shortenedWidgets } from "./automation.js"

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
export const linkAddress = (url) => `${window.location.origin}${url}`

/** Whether the thing being shared holds money, from what it is made of: `null` when that can’t be told (the dialog then says “may”). */
function useHoldsMoney(target, catalog) {
  const [state, setState] = useState({ ready: false, money: null })
  useEffect(() => {
    const controller = new AbortController()
    const load = target.type === "dashboard" ? getDashboard(target.id, { signal: controller.signal }) : getSaved(target.id, { signal: controller.signal })
    load
      .then((item) => {
        const configs = target.type === "dashboard" ? item.widgets.filter((w) => !w.unavailable).map((w) => w.config || w.report?.config) : [item.config]
        setState({ ready: true, money: holdsMoney(catalog, configs) })
      })
      .catch(() => !controller.signal.aborted && setState({ ready: true, money: null }))
    return () => controller.abort()
  }, [target.id, target.type, catalog])
  return state
}

/** Copy to the clipboard, saying so; falls back to selecting the text when the browser won’t let a page copy. */
function CopyButton({ text, inputRef }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setDone(true)
      setTimeout(() => setDone(false), 2500)
    } catch {
      inputRef?.current?.select()
      toast.error("Couldn’t copy. The link is selected: press Ctrl+C.")
    }
  }
  return (
    <Button type="button" variant="outline" onClick={copy}>
      {done ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
      {done ? "Copied" : "Copy link"}
    </Button>
  )
}

/**
 * Share a saved report or a dashboard as a read-only link. Nothing is shared until Create link is pressed. The link is a snapshot taken
 * now, shown once in full with a copy button; it works for 1, 7 or 30 days or until it is turned off.
 * `target` is `{ type: "report" | "dashboard", id, name }`.
 */
export function ShareDialog({ target, catalog, onClose, onCreated }) {
  const formId = useId()
  const [days, setDays] = useState(7)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [link, setLink] = useState(null)
  const money = useHoldsMoney(target, catalog)
  const inputRef = useRef(null)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError("")
    try {
      const made = await createShareLink(shareBody(target.type === "dashboard" ? { dashboardId: target.id } : { savedReportId: target.id }, days, zone))
      setLink(made)
      announceAutomationsChanged()
      onCreated?.(made)
    } catch (err) {
      // A link may well have been made even though the answer never came: say so, and show the lists, which are the truth.
      if (unknownOutcome(err)) { setError(`${UNKNOWN_OUTCOME} A link may have been created; it would be listed under Share links.`); announceAutomationsChanged() } else setError(errorMessage(err, "Couldn’t create the link."))
    }
    setBusy(false)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Share “{target.name}”</DialogTitle>
          <DialogDescription>{link ? "Your link is ready." : `A read-only link to a snapshot of this ${target.type}. No account is needed to open it.`}</DialogDescription>
        </DialogHeader>
        {!link ? (
          <form id={formId} onSubmit={submit} className="grid gap-3">
            <fieldset className="grid gap-1.5">
              <legend className="mb-1 text-sm font-medium">The link works for</legend>
              <div className="flex flex-wrap gap-2">
                {SHARE_DAYS.map((d) => (
                  <label key={d.value} className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50">
                    <input type="radio" name="share-days" className="size-4" checked={days === d.value} onChange={() => setDays(d.value)} />{d.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div role="note" className="grid gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-3 text-sm text-amber-950 dark:text-amber-200">
              <p className="flex items-start gap-2 font-medium"><TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{SHARE_WARNING}</p>
              <ul className="ml-6 grid list-disc gap-1">
                {shareNotes({ money: money.ready ? money.money : null }).map((note) => <li key={note}>{note}</li>)}
              </ul>
            </div>
            {error && <ErrorNotice message={error} />}
          </form>
        ) : (
          <div className="grid gap-3">
            <div className="flex flex-wrap gap-2">
              <input ref={inputRef} readOnly aria-label="Share link" className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-transparent px-3 text-sm" value={linkAddress(link.url)} onFocus={(e) => e.target.select()} />
              <CopyButton text={linkAddress(link.url)} inputRef={inputRef} />
            </div>
            <p className="text-sm text-muted-foreground">Works until {formatInZone(link.expiresAt, zone)}. {SHARE_WARNING}</p>
            {shortenedWidgets(link.leftOut) && <p role="status" className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">{shortenedWidgets(link.leftOut)}</p>}
            <p className="text-xs text-muted-foreground">You can copy it again, or turn it off, under Automations in Saved.</p>
          </div>
        )}
        <DialogFooter>
          {!link ? (
            <>
              <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" form={formId} disabled={busy || !money.ready}>
                {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Create link
              </Button>
            </>
          ) : (
            <Button type="button" onClick={onClose}>Done</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
