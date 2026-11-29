import { useEffect, useState } from "react"

import * as docsApi from "@/api/documents.api"
import { cn } from "@/lib/utils"
import { typeMeta } from "./lib"

// Preview images are fetched once per item version and kept for the session.
const cache = new Map()
const keyOf = (item) => `${item._id}:${item.file?.no}:${item.hasThumbnail}`

function load(item) {
  const key = keyOf(item)
  if (!cache.has(key)) {
    const p = docsApi
      .fetchThumbnail(item._id)
      .then((res) => URL.createObjectURL(res.data))
      .catch(() => {
        cache.delete(key) // try again next time
        return null
      })
    cache.set(key, p)
  }
  return cache.get(key)
}

export function useThumbnailUrl(item) {
  const wanted = item.kind === "file" && item.hasThumbnail
  const [url, setUrl] = useState(null)
  const key = keyOf(item)
  useEffect(() => {
    if (!wanted) return setUrl(null)
    let live = true
    load(item).then((u) => live && setUrl(u))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key covers what matters
  }, [key, wanted])
  return url
}

/** Small icon, or the preview image, for a row. */
export function ItemIcon({ item, className }) {
  const url = useThumbnailUrl(item)
  const Icon = typeMeta(item.type).icon
  if (url) return <img src={url} alt="" className={cn("size-7 shrink-0 rounded-sm border bg-white object-cover object-top", className)} />
  return (
    <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground", item.kind === "folder" && "bg-sky-500/10 text-sky-700 dark:text-sky-400", className)} aria-hidden="true">
      <Icon className="size-4" />
    </span>
  )
}

/** The picture at the top of a card: the preview image, or a drawn page / folder. */
export function ItemPreview({ item }) {
  const url = useThumbnailUrl(item)
  const Icon = typeMeta(item.type).icon
  return (
    <div className="relative flex aspect-[16/10] items-end justify-center overflow-hidden border-b bg-muted/50" aria-hidden="true">
      {url ? (
        <img src={url} alt="" loading="lazy" decoding="async" className="size-full object-cover object-top" />
      ) : item.kind === "folder" ? (
        <Icon className="mb-auto mt-auto size-14 text-sky-600/70 dark:text-sky-400/70" strokeWidth={1.25} />
      ) : (
        <>
          <Icon className="absolute top-3 left-3 size-4 text-muted-foreground" />
          <div className="flex h-[82%] w-1/2 translate-y-[4%] flex-col gap-[6%] rounded-t-md bg-white p-[7%] shadow-sm ring-1 ring-foreground/10">
            <div className="h-[9%] w-full rounded-[2px] bg-neutral-800" />
            <div className="h-[7%] w-2/3 rounded-[2px] bg-neutral-300" />
            {[100, 92, 96, 70, 100, 84].map((width, i) => (
              <div key={i} className="h-[4%] rounded-[2px] bg-neutral-200" style={{ width: `${width}%` }} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
