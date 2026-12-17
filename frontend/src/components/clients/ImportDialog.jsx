import { useId, useMemo, useRef, useState } from "react"
import { Download, FileUp, LoaderCircle } from "lucide-react"
import { toast } from "sonner"

import { errorMessage, importClients } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { plural } from "@/components/documents/lib"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { downloadCsv } from "@/lib/csv.js"
import { autoMap, buildRows, duplicateTargets, importFields, MAX_IMPORT_ROWS, readClientCsv, templateCsv } from "./csv.js"
import { ErrorNotice } from "./shared.jsx"

const MAX_BYTES = 2 * 1024 * 1024

function Summary({ result, dryRun }) {
  const items = [
    { value: result.created, title: dryRun ? "Ready to import" : "Imported" },
    { value: result.duplicates.length, title: "Already exist" },
    { value: result.errors.length, title: "Have problems" },
  ]
  return (
    <dl className="grid grid-cols-3 gap-2 text-center">
      {items.map((item) => (
        <div key={item.title} className="rounded-lg border px-2 py-2">
          <dd className="text-xl font-semibold tabular-nums">{item.value}</dd>
          <dt className="text-xs text-muted-foreground">{item.title}</dt>
        </div>
      ))}
    </dl>
  )
}

/** Import clients from a CSV file: choose it, match the columns, check every row, then import. */
export function ImportDialog({ fields: customFields = [], onClose, onDone }) {
  const fileId = useId()
  const fileRef = useRef(null)
  const defs = useMemo(() => importFields(customFields), [customFields])
  const [file, setFile] = useState(null) // { name, headers, rows }
  const [mapping, setMapping] = useState([])
  const [result, setResult] = useState(null) // { ...server result, dryRun }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const labelOf = (key) => defs.find((f) => f.key === key)?.label || key
  const clash = duplicateTargets(mapping)
  const nameMapped = mapping.includes("name")
  const finished = result && !result.dryRun
  const rows = useMemo(() => (file ? buildRows(file.rows, mapping) : []), [file, mapping])
  const nameOf = (row) => rows[row - 1]?.name || "No name"

  async function choose(event) {
    const picked = event.target.files?.[0]
    event.target.value = ""
    if (!picked) return
    setError(null)
    setResult(null)
    if (picked.size > MAX_BYTES) { setError("That file is over 2 MB. Split it into smaller files."); return }
    const { headers, rows: data } = readClientCsv(await picked.text())
    if (!headers.length || !data.length) { setError("That file has no rows. The first row must list the column names, followed by one row per client."); return }
    if (data.length > MAX_IMPORT_ROWS) { setError(`That file has ${data.length.toLocaleString("en-US")} rows. Import up to ${MAX_IMPORT_ROWS.toLocaleString("en-US")} at a time.`); return }
    setFile({ name: picked.name, headers, rows: data })
    setMapping(autoMap(headers, defs))
  }

  const remap = (index) => (event) => {
    setResult(null)
    setMapping((old) => old.map((key, i) => (i === index ? event.target.value : key)))
  }

  async function run(dryRun) {
    setBusy(true)
    setError(null)
    try {
      const { data } = await importClients(rows, dryRun)
      setResult(data.data)
      if (!dryRun) {
        toast.success(`${plural(data.data.created, "client")} imported`)
        onDone()
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const problems = result?.errors || []
  const sample = (index) => file.rows.slice(0, 3).map((r) => r[index]).filter(Boolean).join(", ")

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import clients</DialogTitle>
          <DialogDescription>
            Upload a CSV file with one client per row, up to {MAX_IMPORT_ROWS.toLocaleString("en-US")}. Clients that already exist are skipped, and rows with problems are left out.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} id={fileId} type="file" accept=".csv,text/csv" className="sr-only" onChange={choose} />
          <Button variant="outline" type="button" disabled={busy || finished} onClick={() => fileRef.current?.click()}>
            <FileUp data-icon="inline-start" /> {file ? "Choose another file" : "Choose a CSV file"}
          </Button>
          <Button variant="ghost" type="button" onClick={() => downloadCsv("clients-template.csv", templateCsv(customFields))}>
            <Download data-icon="inline-start" /> Download template
          </Button>
          {file && <span className="min-w-0 truncate text-sm text-muted-foreground" aria-live="polite">{file.name} · {plural(file.rows.length, "row")}</span>}
        </div>

        {error && <ErrorNotice message={error} />}

        {file && !finished && (
          <section aria-label="Match columns" className="grid gap-2">
            <h3 className="text-sm font-medium">Match the columns</h3>
            <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border">
              {file.headers.map((header, index) => (
                <li key={index} className="grid items-center gap-2 px-3 py-2 sm:grid-cols-2">
                  <label htmlFor={`${fileId}-col-${index}`} className="min-w-0 text-sm">
                    <span className="block truncate font-medium">{header || `Column ${index + 1}`}</span>
                    <span className="block truncate text-xs text-muted-foreground">{sample(index) || "Empty"}</span>
                  </label>
                  <select id={`${fileId}-col-${index}`} className={fieldClass} value={mapping[index] || ""} onChange={remap(index)} disabled={busy}>
                    <option value="">Don’t import</option>
                    {defs.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                  </select>
                </li>
              ))}
            </ul>
            {!nameMapped && <ErrorNotice message="Match one column to Name. Every client needs a name." />}
            {clash.length > 0 && <ErrorNotice message={`More than one column is set to ${clash.map(labelOf).join(", ")}. Only the last one is used.`} />}
          </section>
        )}

        {result && (
          <section aria-label={finished ? "Import result" : "Check result"} className="grid gap-3" aria-live="polite">
            <Summary result={result} dryRun={result.dryRun} />
            {result.ignoredColumns.length > 0 && (
              <p className="text-sm text-muted-foreground">Not used: {result.ignoredColumns.join(", ")}.</p>
            )}
            {(problems.length > 0 || result.duplicates.length > 0) && (
              <ul className="max-h-56 divide-y overflow-y-auto rounded-lg border text-sm" aria-label="Rows that will be left out">
                {problems.map((p) => (
                  <li key={`e${p.row}`} className="px-3 py-2">
                    <span className="font-medium tabular-nums">Row {p.row}</span> · {nameOf(p.row)}
                    <span className="block text-xs text-destructive">{p.messages.join(". ")}</span>
                  </li>
                ))}
                {result.duplicates.map((d) => (
                  <li key={`d${d.row}`} className="px-3 py-2">
                    <span className="font-medium tabular-nums">Row {d.row}</span> · {nameOf(d.row)}
                    <span className="block text-xs text-muted-foreground">Skipped: a matching client already exists.</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>{finished ? "Close" : "Cancel"}</Button>
          {file && !finished && (
            <Button type="button" variant={result ? "outline" : "default"} disabled={busy || !nameMapped} onClick={() => run(true)}>
              {busy && !result && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Check rows
            </Button>
          )}
          {result && !finished && (
            <Button type="button" disabled={busy || result.created === 0} onClick={() => run(false)}>
              {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Import {plural(result.created, "client")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
