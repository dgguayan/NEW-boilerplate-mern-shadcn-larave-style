import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"

import { ConfirmDialog } from "@/components/documents/dialogs"

/**
 * Warns before unsaved work is lost. The app's router is not a data router, so `useBlocker` is not available:
 * a closing or reloading tab gets the browser's own prompt, and a click on any in-app link asks first.
 * (The browser's Back button is not caught.)
 */
export function LeaveGuard({ when }) {
  const navigate = useNavigate()
  const [target, setTarget] = useState(null)

  useEffect(() => {
    if (!when) return undefined
    const beforeUnload = (event) => {
      event.preventDefault()
      event.returnValue = ""
    }
    const onClick = (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return
      const url = new URL(link.href, window.location.href)
      if (url.origin !== window.location.origin) return
      const to = `${url.pathname}${url.search}${url.hash}`
      if (to === `${window.location.pathname}${window.location.search}${window.location.hash}`) return
      event.preventDefault()
      event.stopPropagation()
      setTarget(to)
    }
    window.addEventListener("beforeunload", beforeUnload)
    document.addEventListener("click", onClick, true)
    return () => {
      window.removeEventListener("beforeunload", beforeUnload)
      document.removeEventListener("click", onClick, true)
    }
  }, [when])

  return (
    <ConfirmDialog
      confirm={target && { title: "Leave without saving?", description: "Your changes to this report haven’t been saved.", action: "Leave without saving", destructive: true, onConfirm: () => navigate(target) }}
      onClose={() => setTarget(null)}
    />
  )
}
