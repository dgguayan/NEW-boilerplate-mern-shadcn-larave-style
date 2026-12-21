import { useCallback, useEffect, useState } from "react"
import { useParams } from "react-router-dom"
import { ChartColumn, Clock, LoaderCircle } from "lucide-react"

import { getPublicReport } from "@/api/reports.api"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { StoredView } from "@/components/reports/StoredView.jsx"
import { bannerText, publicFailure, rangeText } from "@/components/reports/stored.js"
import { useDocumentTitle } from "./public-shared"

/** Tells browsers and crawlers to keep this page and its address to themselves while it is open. */
function usePrivatePage() {
  useEffect(() => {
    // index.html has already added them for this address; only add what is missing.
    const added = [["referrer", "no-referrer"], ["robots", "noindex, nofollow"]].filter(([name]) => !document.head.querySelector(`meta[name="${name}"][data-shared-report]`)).map(([name, content]) => {
      const tag = document.createElement("meta")
      tag.name = name
      tag.content = content
      document.head.append(tag)
      return tag
    })
    return () => added.forEach((tag) => tag.remove())
  }, [])
}

/**
 * A report shared with a link: a frozen snapshot that anyone with the address can read, no account needed. It draws what was stored and
 * goes nowhere. It calls only the one public endpoint, with no sign-in token, and the address is never written anywhere else.
 */
export default function SharedReport() {
  const { token } = useParams()
  const [state, setState] = useState({ status: "loading" })
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  usePrivatePage()
  useDocumentTitle(state.report ? state.report.title : "Shared report")

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: "loading" })
    getPublicReport(token, { signal: controller.signal })
      .then((report) => setState({ status: "ready", report }))
      .catch((err) => { if (!controller.signal.aborted) setState({ status: "failed", failure: publicFailure(err) }) })
    return () => controller.abort()
  }, [token, attempt])

  const report = state.report
  const asOf = Boolean(report?.data?.asOf)
  const range = report ? rangeText({ range: report.range, asOf, takenAt: report.takenAt }) : ""
  return (
    <div className="min-h-dvh bg-muted/30">
      <header className="border-b bg-background">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 font-semibold">
          <ChartColumn className="size-5 shrink-0 text-primary" aria-hidden="true" />
          <span className="truncate">Shared report</span>
        </div>
      </header>
      <main className="mx-auto grid max-w-6xl gap-4 px-4 py-8">
        {state.status === "loading" && (
          <div className="grid gap-3" aria-busy="true" role="status">
            <span className="sr-only"><LoaderCircle className="inline size-4 animate-spin" aria-hidden="true" /> Loading the report…</span>
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-64 w-full" />
          </div>
        )}
        {state.status === "failed" && (
          <div className="mx-auto flex max-w-md flex-col items-center gap-2 py-16 text-center" role="status">
            <ChartColumn className="size-8 text-muted-foreground" aria-hidden="true" />
            <h1 className="text-lg font-semibold">{state.failure.title}</h1>
            <p className="text-sm text-muted-foreground">{state.failure.text}</p>
            {state.failure.kind !== "closed" && <Button variant="outline" size="sm" onClick={retry}>Try again</Button>}
          </div>
        )}
        {report && (
          <>
            <p className="flex items-start gap-2 rounded-lg border bg-background px-4 py-2.5 text-sm" role="note">
              <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>{bannerText({ takenAt: report.takenAt, expiresAt: report.expiresAt })}</span>
            </p>
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight">{report.title}</h1>
              {range && <p className="mt-0.5 text-sm text-muted-foreground">{range}</p>}
            </div>
            <StoredView data={report.data} name={report.title} takenAt={report.takenAt} />
            <p className="text-xs text-muted-foreground">This is a snapshot: the figures don’t change, and the workspace can turn the link off at any time.</p>
          </>
        )}
      </main>
    </div>
  )
}
