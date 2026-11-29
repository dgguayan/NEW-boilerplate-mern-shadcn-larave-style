import { createColumnHelper } from "@tanstack/react-table"
import {
  ArchiveRestore,
  Copy,
  Download,
  Eye,
  FileUp,
  FolderInput,
  FolderOpen,
  Info,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Star,
  StarOff,
  Trash2,
  Users,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SortableHeader, selectColumn } from "@/components/data-table/columns.jsx"
import { ACCESS_META, formatFileSize, plural, typeGroup, typeMeta } from "./lib"
import { ItemIcon, ItemPreview } from "./Thumb"

const columnHelper = createColumnHelper()
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" })
export const formatDate = (value) => (value ? dateFormat.format(new Date(value)) : "—")
export const locationOf = (item) => (item.path?.length ? item.path.map((p) => p.name).join(" / ") : "Top level")

export const columnLabels = {
  name: "Name",
  location: "Location",
  type: "Type",
  access: "Who can see it",
  owner: "Owner",
  tags: "Tags",
  size: "Size",
  versionCount: "Versions",
  updatedAt: "Modified",
  createdAt: "Created",
  recentAt: "Last opened",
  deletedAt: "Moved to trash",
  deletedBy: "Moved by",
  purgeAt: "Deleted for good",
}

/** "Private", "Everyone can view"… plus how many people it is shared with by name. */
export const accessText = (item) => {
  const base = item.access === "private" && item.isMine && !item.sharedWith?.length ? "Only me" : (ACCESS_META[item.access] || ACCESS_META.private).label
  const people = item.sharedWith?.length || 0
  return people ? `${base} · ${people} ${people === 1 ? "person" : "people"}` : base
}

export function AccessLabel({ item, short = false }) {
  const meta = ACCESS_META[item.access] || ACCESS_META.private
  const Icon = item.sharedWith?.length || item.sharedWithMe ? Users : meta.icon
  const label = (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="truncate">{item.sharedWithMe && item.access === "private" ? "Shared with you" : accessText(item)}</span>
    </span>
  )
  if (short || !item.accessFrom) return label
  return (
    <span className="inline-flex flex-col leading-tight" title={`Set on the folder “${item.accessFrom.name}”`}>
      {label}
      <span className="truncate text-xs text-muted-foreground">from “{item.accessFrom.name}”</span>
    </span>
  )
}

function NameCell({ item, actions }) {
  if (item.snippet) {
    // Search results: the matching text from inside the document under its name.
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <ItemIcon item={item} />
        <div className="min-w-0">
          <NameCell item={{ ...item, snippet: null, plain: true }} actions={actions} />
          <p className="truncate text-xs text-muted-foreground" title={item.snippet}>
            {item.snippet}
          </p>
        </div>
      </div>
    )
  }
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {!item.plain && <ItemIcon item={item} />}
      <button
        type="button"
        className="min-w-0 truncate text-left font-medium underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
        onClick={() => actions.open(item)}
        title={item.name}
      >
        {item.name}
        <span className="sr-only">{item.kind === "folder" ? ", open folder" : ", preview"}</span>
      </button>
      {item.starred && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-500" aria-label="Starred" />}
      {item.demo && (
        <Badge variant="outline" className="shrink-0 px-1.5 text-[10px] text-muted-foreground">
          Sample
        </Badge>
      )}
    </div>
  )
}

/** Row actions: what this person can do with the item. */
export function ItemMenu({ item, actions, row, trigger }) {
  const file = item.kind === "file"
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger || (
          <Button variant="ghost" size="icon" className="size-8">
            <span className="sr-only">Actions for {item.name}</span>
            <MoreHorizontal className="size-4" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="truncate">{item.name}</DropdownMenuLabel>
        <DropdownMenuItem onClick={() => actions.open(item)}>
          {file ? <Eye /> : <FolderOpen />}
          {file ? "Preview" : "Open folder"}
        </DropdownMenuItem>
        {file && (
          <DropdownMenuItem onClick={() => actions.download(item)}>
            <Download />
            Download
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => actions.details(item)}>
          <Info />
          Details and versions
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => actions.star(item)}>
          {item.starred ? <StarOff /> : <Star />}
          {item.starred ? "Remove star" : "Star"}
        </DropdownMenuItem>
        {(item.canEdit || file) && <DropdownMenuSeparator />}
        {item.canEdit && file && (
          <DropdownMenuItem onClick={() => actions.newVersion(item)}>
            <FileUp />
            Upload new version
          </DropdownMenuItem>
        )}
        {item.canEdit && (
          <DropdownMenuItem onClick={() => actions.rename(item)}>
            <Pencil />
            Rename
          </DropdownMenuItem>
        )}
        {item.canEdit && (
          <DropdownMenuItem onClick={() => actions.move(item)}>
            <FolderInput />
            Move to…
          </DropdownMenuItem>
        )}
        {file && (
          <DropdownMenuItem onClick={() => actions.copy(item)}>
            <Copy />
            Make a copy
          </DropdownMenuItem>
        )}
        {row && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => row.pin(row.getIsPinned() ? false : "top")}>
              {row.getIsPinned() ? <PinOff /> : <Pin />}
              {row.getIsPinned() ? "Unpin row" : "Pin to top"}
            </DropdownMenuItem>
          </>
        )}
        {item.canEdit && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => actions.trash(item)}>
              <Trash2 />
              Move to trash
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const actionsColumn = (render) =>
  columnHelper.display({
    id: "actions",
    size: 52,
    enableCellSelection: false,
    enableHiding: false,
    enablePinning: false,
    enableResizing: false,
    cell: ({ row }) => (row.getIsGrouped() ? null : render(row)),
  })

/** Columns of the library views (All, Starred, Recent, Search). */
export function createColumns(actions, { recent = false } = {}) {
  return columnHelper.columns([
    selectColumn(columnHelper, { allLabel: "Select all on this page", rowLabel: (item) => `Select ${item.name}` }),
    columnHelper.accessor("name", {
      size: 340,
      filterFn: "includesString",
      sortFn: "text",
      header: ({ column }) => <SortableHeader column={column} label="Name" />,
      cell: ({ row }) => <NameCell item={row.original} actions={actions} />,
    }),
    columnHelper.accessor(locationOf, {
      id: "location",
      size: 200,
      filterFn: "includesString",
      sortFn: "text",
      header: ({ column }) => <SortableHeader column={column} label="Location" />,
      cell: ({ row, getValue }) =>
        row.original.parentId ? (
          <button type="button" className="truncate text-left text-muted-foreground underline-offset-4 hover:underline" onClick={() => actions.openFolder(row.original.parentId)}>
            {getValue()}
          </button>
        ) : (
          <span className="text-muted-foreground">{getValue()}</span>
        ),
    }),
    columnHelper.accessor((item) => typeGroup(item.type), {
      id: "type",
      size: 130,
      filterFn: "equalsString",
      sortFn: "text",
      header: ({ column }) => <SortableHeader column={column} label="Type" />,
      cell: ({ row }) => typeMeta(row.original.type).label,
    }),
    columnHelper.accessor("access", {
      size: 190,
      filterFn: "equalsString",
      sortFn: "text",
      header: ({ column }) => <SortableHeader column={column} label="Who can see it" />,
      cell: ({ row }) => <AccessLabel item={row.original} />,
    }),
    columnHelper.accessor((item) => item.owner?.name || "", {
      id: "owner",
      size: 150,
      filterFn: "includesString",
      sortFn: "text",
      header: ({ column }) => <SortableHeader column={column} label="Owner" />,
      cell: ({ row, getValue }) => (row.original.isMine ? "You" : getValue()),
    }),
    columnHelper.accessor((item) => item.tags.join(", "), {
      id: "tags",
      size: 180,
      filterFn: "includesString",
      header: () => "Tags",
      cell: ({ row }) => (
        <div className="flex gap-1 overflow-hidden">
          {row.original.tags.map((tag) => (
            <Badge key={tag} variant="secondary" className="shrink-0 font-normal">
              {tag}
            </Badge>
          ))}
        </div>
      ),
    }),
    columnHelper.accessor("size", {
      size: 110,
      sortFn: "basic",
      header: ({ column }) => <SortableHeader column={column} label="Size" align="right" />,
      cell: ({ row }) => (
        <span className="block text-right text-muted-foreground tabular-nums">
          {row.original.kind === "folder" ? plural(row.original.childCount ?? 0, "item") : formatFileSize(row.original.size)}
        </span>
      ),
    }),
    columnHelper.accessor("versionCount", {
      size: 100,
      sortFn: "basic",
      header: ({ column }) => <SortableHeader column={column} label="Versions" align="right" />,
      cell: ({ row, getValue }) => <span className="block text-right tabular-nums">{row.original.kind === "file" ? getValue() : "—"}</span>,
    }),
    ...(recent
      ? [
          columnHelper.accessor("recentAt", {
            size: 140,
            filterFn: "inMonthYear",
            sortFn: "datetime",
            header: ({ column }) => <SortableHeader column={column} label="Last opened" />,
            cell: ({ getValue }) => <span className="tabular-nums">{formatDate(getValue())}</span>,
          }),
        ]
      : []),
    columnHelper.accessor("updatedAt", {
      size: 140,
      filterFn: "inMonthYear",
      sortFn: "datetime",
      header: ({ column }) => <SortableHeader column={column} label="Modified" />,
      cell: ({ getValue }) => <span className="tabular-nums">{formatDate(getValue())}</span>,
    }),
    columnHelper.accessor("createdAt", {
      size: 140,
      sortFn: "datetime",
      header: ({ column }) => <SortableHeader column={column} label="Created" />,
      cell: ({ getValue }) => <span className="tabular-nums">{formatDate(getValue())}</span>,
    }),
    actionsColumn((row) => <ItemMenu item={row.original} actions={actions} row={row} />),
  ])
}

/** Columns of the Trash view. */
export function createTrashColumns(actions) {
  return columnHelper.columns([
    selectColumn(columnHelper, { allLabel: "Select all on this page", rowLabel: (item) => `Select ${item.name}` }),
    columnHelper.accessor("name", {
      size: 320,
      filterFn: "includesString",
      sortFn: "text",
      header: ({ column }) => <SortableHeader column={column} label="Name" />,
      cell: ({ row }) => (
        <div className="flex min-w-0 items-center gap-2.5">
          <ItemIcon item={row.original} />
          <span className="truncate font-medium">{row.original.name}</span>
          {row.original.contained > 0 && <span className="shrink-0 text-xs text-muted-foreground">and {plural(row.original.contained, "item")} inside</span>}
        </div>
      ),
    }),
    columnHelper.accessor((item) => typeGroup(item.type), {
      id: "type",
      size: 130,
      filterFn: "equalsString",
      header: ({ column }) => <SortableHeader column={column} label="Type" />,
      cell: ({ row }) => typeMeta(row.original.type).label,
    }),
    columnHelper.accessor((item) => item.owner?.name || "", {
      id: "owner",
      size: 150,
      filterFn: "includesString",
      header: ({ column }) => <SortableHeader column={column} label="Owner" />,
      cell: ({ row, getValue }) => (row.original.isMine ? "You" : getValue()),
    }),
    columnHelper.accessor("deletedAt", {
      size: 150,
      filterFn: "inMonthYear",
      sortFn: "datetime",
      header: ({ column }) => <SortableHeader column={column} label="Moved to trash" />,
      cell: ({ getValue }) => <span className="tabular-nums">{formatDate(getValue())}</span>,
    }),
    columnHelper.accessor("deletedBy", {
      size: 140,
      filterFn: "includesString",
      header: ({ column }) => <SortableHeader column={column} label="Moved by" />,
    }),
    columnHelper.accessor("purgeAt", {
      size: 150,
      sortFn: "datetime",
      header: ({ column }) => <SortableHeader column={column} label="Deleted for good" />,
      cell: ({ getValue }) => <span className="tabular-nums">{formatDate(getValue())}</span>,
    }),
    actionsColumn((row) => (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8">
            <span className="sr-only">Actions for {row.original.name}</span>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel className="truncate">{row.original.name}</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => actions.restore(row.original)}>
            <ArchiveRestore />
            Restore
          </DropdownMenuItem>
          {row.original.canPurge && (
            <DropdownMenuItem variant="destructive" onClick={() => actions.purge(row.original)}>
              <Trash2 />
              Delete for good
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    )),
  ])
}

/** A card for the grid layout. */
export function ItemCard({ row, actions }) {
  const item = row.original
  const details = item.kind === "folder" ? plural(item.childCount ?? 0, "item") : [formatFileSize(item.size), item.pages ? plural(item.pages, "page") : null].filter(Boolean).join(" · ")
  return (
    <Card className={cn("group/card relative h-full gap-0 overflow-hidden py-0", row.getIsSelected() && "ring-2 ring-primary")}>
      <button type="button" className="text-left focus-visible:outline-none" onClick={() => actions.open(item)} tabIndex={-1} aria-hidden="true">
        <ItemPreview item={item} />
      </button>
      <div className="absolute top-2 left-2 rounded-sm bg-background/90 p-0.5 opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100 data-[checked=true]:opacity-100" data-checked={row.getIsSelected()}>
        <Checkbox checked={row.getIsSelected()} onCheckedChange={(v) => row.toggleSelected(v === true)} aria-label={`Select ${item.name}`} />
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-3">
        <div className="flex items-start gap-1">
          <button type="button" className="min-w-0 flex-1 text-left text-sm leading-snug font-medium underline-offset-4 hover:underline" onClick={() => actions.open(item)}>
            <span className="line-clamp-2">{item.name}</span>
            <span className="sr-only">{item.kind === "folder" ? ", open folder" : ", preview"}</span>
          </button>
          {item.starred && <Star className="mt-0.5 size-3.5 shrink-0 fill-amber-400 text-amber-500" aria-label="Starred" />}
          <ItemMenu
            item={item}
            actions={actions}
            trigger={
              <Button variant="ghost" size="icon" className="-mt-1 -mr-1 size-7 shrink-0">
                <span className="sr-only">Actions for {item.name}</span>
                <MoreHorizontal className="size-4" />
              </Button>
            }
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <Badge variant="secondary">{typeMeta(item.type).label}</Badge>
          {details && <span>{details}</span>}
          {item.demo && <span>Sample</span>}
        </div>
        <div className="mt-auto flex items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
          <AccessLabel item={item} short />
          <span className="tabular-nums">{formatDate(item.updatedAt)}</span>
        </div>
      </div>
    </Card>
  )
}
