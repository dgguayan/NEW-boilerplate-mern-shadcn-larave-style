import { useMemo, useState } from "react"
import { DateTime } from "luxon"
import { Bell, Eye, LoaderCircle, Radio, Trash2 } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { Button } from "@/components/ui/button"
import { fieldClass } from "@/components/admin/shared"
import { distanceBetween, formatDistance } from "../lib/geo"
import { useMapWorkspace } from "../MapContext"
import { useConfirm } from "../ConfirmDialog"
import { Switch } from "../Switch"
import { PEOPLE_COLOR } from "../lib/overlays"

const DURATIONS = [
  { minutes: 15, label: "15 minutes" },
  { minutes: 60, label: "1 hour" },
  { minutes: 240, label: "4 hours" },
  { minutes: 480, label: "8 hours" },
]
const TRIGGERS = [
  { id: "both", label: "enters or leaves" },
  { id: "enter", label: "enters" },
  { id: "leave", label: "leaves" },
]
const triggerText = (id) => TRIGGERS.find((t) => t.id === id)?.label || id
const ago = (date) => DateTime.fromJSDate(new Date(date)).toRelative({ style: "short" })

const Heading = ({ id, children }) => (
  <h3 id={id} className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
    {children}
  </h3>
)

/** Live location sharing (opt-in, timed) and boundary alerts on drawn areas. */
export function LivePanel() {
  const ws = useMapWorkspace()
  const { liveSharing, drawings, units, me, select, flyTo, setPanel, online } = ws
  const { live, error, start, extend, stop, starting, lastSent } = liveSharing
  const [minutes, setMinutes] = useState(60)
  const [confirm, confirmDialog] = useConfirm()

  const mine = live?.me
  const people = live?.people || []

  return (
    <div className="space-y-5 p-3">
      {error && !live && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

      <section aria-labelledby="live-share" className="space-y-2">
        <Heading id="live-share">Share my location</Heading>
        {!mine ? (
          <>
            <p className="text-sm text-muted-foreground">
              Everyone in this workspace sees where you are on this map until the time runs out or you stop. It runs only while this page is open: leaving the
              Map page or signing out stops it, and after closing the tab you disappear for others within {live?.staleAfterMinutes ?? 10} minutes at most.
            </p>
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <label htmlFor="share-for" className="mb-1 block text-sm font-medium">
                  For
                </label>
                <select id="share-for" className={fieldClass} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
                  {DURATIONS.map((d) => (
                    <option key={d.minutes} value={d.minutes}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <Button size="sm" onClick={() => start(minutes).catch(() => {})} disabled={starting || !online}>
                {starting ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <Radio data-icon="inline-start" />}
                Start sharing
              </Button>
            </div>
            {!online && <p className="text-xs text-muted-foreground">You're offline. Sharing needs a connection.</p>}
          </>
        ) : (
          <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
            <p className="flex items-center gap-2 font-medium">
              <span className="size-2 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" aria-hidden="true" />
              Sharing until {DateTime.fromISO(mine.expiresAt).toFormat("t")}
            </p>
            <p className="text-xs text-muted-foreground">
              Last sent {lastSent ? ago(lastSent.at) : ago(mine.seenAt)}
              {mine.accuracy != null && ` · accurate to about ${formatDistance(mine.accuracy, units)}`}
              {!online && " · offline: updates resume when you reconnect"}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="destructive" onClick={stop}>
                Stop sharing
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  extend(60)
                    .then((share) => toast.success(`Sharing until ${DateTime.fromISO(share.expiresAt).toFormat("t")}`))
                    .catch(() => {})
                }
              >
                Add 1 hour
              </Button>
            </div>
            {live.watchingMe.length > 0 && (
              <div className="border-t pt-2">
                <p className="flex items-center gap-1.5 text-xs font-medium">
                  <Eye className="size-3.5" aria-hidden="true" />
                  Alerts that can notify others about you
                </p>
                <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {live.watchingMe.map((w, i) => (
                    <li key={i}>
                      {w.owner} · when {w.anyone ? "anyone sharing" : "you"} {triggerText(w.trigger)} “{w.area}”
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="live-people" className="space-y-2">
        <Heading id="live-people">Sharing now</Heading>
        {!live && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
        {live && people.length === 0 && <p className="text-sm text-muted-foreground">Nobody else is sharing their location right now.</p>}
        {people.length > 0 && (
          <ul className="divide-y rounded-lg border" aria-label="People sharing their location">
            {people.map((p) => (
              <li key={p.userId}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
                  onClick={() => {
                    flyTo(p, 16)
                    select({ type: "result", id: `person-${p.userId}`, lng: p.lng, lat: p.lat, name: p.name, address: `Sharing their live location · ±${formatDistance(p.accuracy || 0, units)}`, person: p })
                  }}
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full text-[0.65rem] font-bold text-white" aria-hidden="true" style={{ background: PEOPLE_COLOR, opacity: p.lastSeen ? 0.5 : 1 }}>
                    {(p.name || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{p.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {p.lastSeen ? `Last seen ${ago(p.seenAt)}` : `Updated ${ago(p.seenAt)}`}
                      {me && ` · ${formatDistance(distanceBetween(me, p), units)} from you`}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">until {DateTime.fromISO(p.expiresAt).toFormat("t")}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Alerts live={live} drawings={drawings} confirm={confirm} refresh={liveSharing.refresh} setPanel={setPanel} />
      {confirmDialog}
    </div>
  )
}

function Alerts({ live, drawings, confirm, refresh, setPanel }) {
  const areas = useMemo(() => drawings.filter((d) => d.drawing.geometry.type === "Polygon"), [drawings])
  const [form, setForm] = useState({ drawingId: "", subjectId: "", trigger: "both" })
  const [busy, setBusy] = useState(false)
  const alerts = live?.alerts || []

  const create = async (e) => {
    e.preventDefault()
    if (!form.drawingId) return
    setBusy(true)
    try {
      await mapApi.createAlert({ drawingId: form.drawingId, subjectId: form.subjectId || null, trigger: form.trigger })
      toast.success("Alert added. It notifies you in the bell.")
      setForm((f) => ({ ...f, drawingId: "" }))
      await refresh()
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "Couldn't add the alert."))
    } finally {
      setBusy(false)
    }
  }
  const act = async (fn, ok) => {
    try {
      await fn()
      if (ok) toast.success(ok)
      await refresh()
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "That didn't work."))
    }
  }

  return (
    <section aria-labelledby="live-alerts" className="space-y-2">
      <Heading id="live-alerts">Boundary alerts</Heading>
      <p className="text-sm text-muted-foreground">
        Get a notification when someone who is sharing their location enters or leaves one of your areas. People who don't share are never tracked, and people who
        share can see which alerts watch them.
      </p>
      {areas.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Alerts watch drawn areas.{" "}
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setPanel("draw")}>
            Draw a polygon, rectangle or circle
          </Button>{" "}
          first.
        </p>
      ) : (
        <form onSubmit={create} className="space-y-2 rounded-lg border p-3">
          <div>
            <label htmlFor="alert-area" className="mb-1 block text-sm font-medium">
              Area
            </label>
            <select id="alert-area" className={fieldClass} value={form.drawingId} onChange={(e) => setForm({ ...form, drawingId: e.target.value })}>
              <option value="">Choose an area…</option>
              {areas.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.isMine ? "" : ` (by ${d.owner?.name || "someone"})`}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="alert-who" className="mb-1 block text-sm font-medium">
                When
              </label>
              <select id="alert-who" className={fieldClass} value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
                <option value="">Anyone sharing</option>
                {(live?.members || []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="alert-trigger" className="mb-1 block text-sm font-medium">
                Does this
              </label>
              <select id="alert-trigger" className={fieldClass} value={form.trigger} onChange={(e) => setForm({ ...form, trigger: e.target.value })}>
                {TRIGGERS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <Button type="submit" size="sm" disabled={!form.drawingId || busy}>
            {busy ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <Bell data-icon="inline-start" />}
            Add alert
          </Button>
        </form>
      )}

      {areas.length > 0 && live && alerts.length === 0 && <p className="text-sm text-muted-foreground">No alerts yet.</p>}
      {alerts.length > 0 && (
        <ul className="divide-y rounded-lg border" aria-label="Your alerts">
          {alerts.map((a) => (
            <li key={a.id} className="flex items-start gap-2 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{a.areaName || "Deleted area"}</p>
                <p className="text-xs text-muted-foreground">
                  When {a.subjectName ? (a.subjectName === "You" ? "you" : a.subjectName) : "anyone sharing"} {triggerText(a.trigger)}
                  {a.lastFiredAt && ` · last ${ago(a.lastFiredAt)}`}
                </p>
                {!a.areaAvailable && <p className="text-xs text-destructive">This area is no longer shared with you, so the alert can't fire.</p>}
              </div>
              <Switch
                id={`alert-on-${a.id}`}
                checked={a.active}
                label={`Alert for ${a.areaName || "deleted area"}`}
                onChange={(active) => act(() => mapApi.updateAlert(a.id, { active }), active ? "Alert resumed" : "Alert paused")}
              />
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-destructive"
                aria-label={`Delete alert for ${a.areaName || "deleted area"}`}
                title="Delete"
                onClick={async () => (await confirm({ title: "Delete this alert?", description: "You'll stop getting notifications for this area." })) && act(() => mapApi.deleteAlert(a.id), "Alert deleted")}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
