import { useCallback, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

/**
 * const [confirm, confirmDialog] = useConfirm()
 * if (await confirm({ title, description, confirmLabel })) …   — render {confirmDialog} once.
 */
export function useConfirm() {
  const [state, setState] = useState(null)
  const resolver = useRef(null)
  const confirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        resolver.current = resolve
        setState(options)
      }),
    []
  )
  const close = (answer) => {
    resolver.current?.(answer)
    resolver.current = null
    setState(null)
  }
  const dialog = (
    <Dialog open={Boolean(state)} onOpenChange={(open) => !open && close(false)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{state?.title}</DialogTitle>
          {state?.description && <DialogDescription>{state.description}</DialogDescription>}
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button variant="destructive" autoFocus onClick={() => close(true)}>
            {state?.confirmLabel || "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return [confirm, dialog]
}
