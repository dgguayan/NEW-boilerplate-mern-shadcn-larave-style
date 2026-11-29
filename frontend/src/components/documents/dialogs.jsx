import { useEffect, useMemo, useState } from "react"
import { ChevronRight, Folder, Home, LoaderCircle } from "lucide-react"

import { cn } from "@/lib/utils"
import { fieldClass } from "@/components/admin/shared"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ACCESS_META } from "./lib"

function Field({ id, label, hint, error, children }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      {children}
      {hint && !error && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

export function VisibilitySelect({ id, value, onChange, disabled }) {
  return (
    <>
      <select id={id} className={fieldClass} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} aria-describedby={`${id}-hint`}>
        {Object.entries(ACCESS_META).map(([key, m]) => (
          <option key={key} value={key}>
            {m.label}
          </option>
        ))}
      </select>
      <p id={`${id}-hint`} className="mt-1 text-xs text-muted-foreground">
        {ACCESS_META[value]?.description}
      </p>
    </>
  )
}

/**
 * New folder, or rename. `onSubmit(values)` returns a promise; its error message is shown here.
 * @param {{ mode: 'folder' | 'rename', item?, parentName? }} target
 */
export function NameDialog({ target, onClose, onSubmit }) {
  const folder = target?.mode === "folder"
  const [name, setName] = useState("")
  const [visibility, setVisibility] = useState("private")
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!target) return
    setName(target.item?.name || "")
    setVisibility("private")
    setError(null)
  }, [target])

  const submit = async (e) => {
    e.preventDefault()
    const value = name.trim()
    if (!value) return setError(folder ? "Enter a folder name." : "Enter a name.")
    if (/[\\/]/.test(value)) return setError("Names can’t contain / or \\.")
    setSaving(true)
    try {
      await onSubmit(folder ? { name: value, visibility } : { name: value })
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{folder ? "New folder" : `Rename ${target?.item?.kind === "folder" ? "folder" : "document"}`}</DialogTitle>
          <DialogDescription>{folder ? `In ${target?.parentName || "the top level"}.` : `Currently “${target?.item?.name}”.`}</DialogDescription>
        </DialogHeader>
        <form id="doc-name-form" onSubmit={submit} noValidate className="grid gap-3">
          <Field id="doc-name" label="Name" error={error}>
            <input
              id="doc-name"
              className={fieldClass}
              value={name}
              maxLength={200}
              autoFocus
              onFocus={(e) => !folder && e.target.select()}
              onChange={(e) => setName(e.target.value)}
              {...(error && { "aria-invalid": true, "aria-describedby": "doc-name-error" })}
            />
          </Field>
          {folder && (
            <Field id="doc-folder-visibility" label="Who can see it">
              <VisibilitySelect id="doc-folder-visibility" value={visibility} onChange={setVisibility} />
            </Field>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="doc-name-form" disabled={saving}>
            {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
            {folder ? "Create folder" : "Rename"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Pick a folder to move or copy into. Only folders the person can add to are offered; a folder
 * being moved, and everything inside it, can't be picked.
 * @param {{ mode: 'move' | 'copy', items: object[] }} target
 */
export function FolderPickerDialog({ target, folders, onClose, onSubmit }) {
  const [selected, setSelected] = useState(null) // null = top level
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    if (!target) return
    setSelected(target.items.length === 1 && target.mode === "copy" ? (target.items[0].parentId ?? null) : null)
    setError(null)
  }, [target])

  const blocked = useMemo(() => {
    const ids = new Set((target?.items || []).filter((i) => i.kind === "folder").map((i) => i._id))
    return (folder) => ids.has(folder._id) || folder.path.some((p) => ids.has(p.id))
  }, [target])

  // Tree order: each folder after its parent, indented by depth.
  const tree = useMemo(() => {
    const byParent = new Map()
    for (const f of folders) {
      const key = f.parentId ?? "root"
      if (!byParent.has(key)) byParent.set(key, [])
      byParent.get(key).push(f)
    }
    const out = []
    const walk = (key, depth) => {
      for (const f of (byParent.get(key) || []).sort((a, b) => a.name.localeCompare(b.name))) {
        out.push({ folder: f, depth })
        walk(f._id, depth + 1)
      }
    }
    walk("root", 0)
    return out
  }, [folders])

  const count = target?.items.length || 0
  const what = count === 1 ? `“${target.items[0].name}”` : `${count} items`
  const submit = async () => {
    setSaving(true)
    setError(null)
    try {
      await onSubmit(selected)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  // A render function, not a component: re-renders keep the focused option mounted.
  const option = ({ id, name, depth, disabled, icon: Icon }) => (
    <li key={id ?? "top"}>
      <button
        type="button"
        role="radio"
        aria-checked={selected === id}
        disabled={disabled}
        onClick={() => setSelected(id)}
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50",
          selected === id && "bg-primary/10 font-medium text-primary hover:bg-primary/15"
        )}
        style={{ paddingLeft: `${0.5 + depth * 1.1}rem` }}
      >
        {depth > 0 && <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate">{name}</span>
        {disabled && <span className="ml-auto shrink-0 text-xs text-muted-foreground">being moved</span>}
      </button>
    </li>
  )

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{target?.mode === "copy" ? `Copy ${what} to…` : `Move ${what} to…`}</DialogTitle>
          <DialogDescription>Folders you can add to.</DialogDescription>
        </DialogHeader>
        <ul role="radiogroup" aria-label="Folder" className="max-h-72 space-y-0.5 overflow-y-auto rounded-lg border p-1">
          {option({ id: null, name: "Top level", depth: 0, icon: Home })}
          {tree.map(({ folder, depth }) => option({ id: folder._id, name: folder.name, depth: depth + 1, icon: Folder, disabled: target?.mode === "move" && blocked(folder) }))}
        </ul>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
            {target?.mode === "copy" ? "Copy here" : "Move here"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** "Are you sure?" with a destructive or plain confirm button. */
export function ConfirmDialog({ confirm, onClose }) {
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={Boolean(confirm)} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{confirm?.title}</DialogTitle>
          <DialogDescription>{confirm?.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={confirm?.destructive ? "destructive" : "default"}
            autoFocus
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                await confirm.onConfirm()
              } finally {
                setBusy(false)
                onClose()
              }
            }}
          >
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
            {confirm?.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Files with the same name as one already in the folder: a new version, or keep both. */
export function ConflictDialog({ conflict, onResolve }) {
  const names = conflict?.matches.map((m) => m.file.name) || []
  return (
    <Dialog open={Boolean(conflict)} onOpenChange={(open) => !open && onResolve(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{names.length === 1 ? `“${names[0]}” is already here` : `${names.length} files are already here`}</DialogTitle>
          <DialogDescription>
            {names.length === 1
              ? "Upload it as a new version of the existing document (its history is kept), or keep both as separate documents."
              : "Upload them as new versions of the existing documents (their history is kept), or keep both copies of each."}
          </DialogDescription>
        </DialogHeader>
        {names.length > 1 && (
          <ul className="max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-sm">
            {names.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onResolve("both")}>
            Keep both
          </Button>
          <Button autoFocus onClick={() => onResolve("version")}>
            Upload as new version{names.length === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
