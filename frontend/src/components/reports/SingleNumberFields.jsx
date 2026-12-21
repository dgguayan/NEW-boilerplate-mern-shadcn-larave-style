import { useMemo } from "react"

import { fieldClass } from "@/components/admin/shared"
import { Field } from "@/components/clients/shared.jsx"
import { dateFieldLabel, entryOf, measureOptions } from "./builder.js"
import { goalGroups, isMoneyGoal } from "./goalView.js"

/**
 * The part of a goal or an alert that is the same: what to measure (a dataset that gives one number, a measure, the date it is counted
 * by) and the filters. `draft` carries `dataset`, `measure`, `dateField` and `filters`; `set(patch)` changes them. A money measure needs one currency.
 */
export function SingleNumberFields({ catalog, draft, people, set, autoFocus = false }) {
  const entry = entryOf(catalog, draft.dataset)
  const measures = measureOptions(entry)
  const money = isMoneyGoal(catalog, draft)
  const groups = useMemo(() => goalGroups(catalog), [catalog])
  const filters = (entry?.filters || []).filter((f) => !f.moneyOnly || money)
  const refs = { User: people.members.map((m) => ({ value: m.id, label: m.name })), Client: people.clients.map((c) => ({ value: c._id, label: c.name })), Team: people.teams.map((t) => ({ value: t._id, label: t.name })) }
  const setFilter = (key, value) => set({ filters: { ...draft.filters, [key]: value } })

  const filterField = (f) => {
    const required = f.key === "currency" && money
    if (f.kind === "flag") {
      return (
        <label key={f.key} className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4" checked={draft.filters[f.key] === true} onChange={(e) => setFilter(f.key, e.target.checked ? true : "")} />{f.label}
        </label>
      )
    }
    if (f.kind === "enum" || f.kind === "reference") {
      const options = f.kind === "enum" ? f.options : refs[f.ref] || []
      // A stored choice that is not in the list any more (a deleted client, a deactivated person) is still sent: show it, so it can be cleared.
      const stored = draft.filters[f.key] ? String(draft.filters[f.key]) : ""
      const unknown = stored && (f.kind === "enum" || options.length > 0) && !options.some((o) => String(o.value) === stored)
      return (
        <Field key={f.key} label={required ? `${f.label} (required)` : f.label}>
          {(fid) => (
            <select id={fid} className={fieldClass} value={draft.filters[f.key] ? String(draft.filters[f.key]) : ""} onChange={(e) => setFilter(f.key, e.target.value)} required={required}>
              <option value="">{required ? "Choose one" : "Any"}</option>
              {unknown && <option value={stored}>Unknown (no longer available)</option>}
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          )}
        </Field>
      )
    }
    return <Field key={f.key} label={f.label}>{(fid) => <input id={fid} className={fieldClass} value={draft.filters[f.key] ?? ""} maxLength={100} onChange={(e) => setFilter(f.key, e.target.value)} />}</Field>
  }

  return (
    <>
      <Field label="What to measure">
        {(id) => (
          <select id={id} className={fieldClass} value={draft.dataset} onChange={(e) => set({ dataset: e.target.value })} required autoFocus={autoFocus}>
            <option value="">Choose a dataset</option>
            {groups.map((g) => <optgroup key={g.module} label={g.label}>{g.items.map((i) => <option key={i.key} value={i.key}>{i.label}</option>)}</optgroup>)}
          </select>
        )}
      </Field>
      {entry && (
        <Field label="Measure">
          {(id) => (
            <select id={id} className={fieldClass} value={draft.measure} onChange={(e) => set({ measure: e.target.value })} required>
              <option value="">Choose a measure</option>
              {measures.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </select>
          )}
        </Field>
      )}
      {entry && (entry.dateFields || []).length > 1 && (
        <Field label="Counted by">
          {(id) => <select id={id} className={fieldClass} value={draft.dateField} onChange={(e) => set({ dateField: e.target.value })}>{entry.dateFields.map((f) => <option key={f} value={f}>{dateFieldLabel(f)}</option>)}</select>}
        </Field>
      )}
      {filters.length > 0 && <div className="grid gap-3 sm:grid-cols-2">{filters.map(filterField)}</div>}
    </>
  )
}
