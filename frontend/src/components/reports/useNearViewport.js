import { useEffect, useState } from "react"

/**
 * True once the element has come within `margin` of the screen, and stays true. A dashboard of 24 widgets loads the ones in view
 * first and the rest as they are scrolled towards, instead of asking the server for all of them at once. Without
 * IntersectionObserver (an old browser, a test) everything counts as near. `force` (printing) makes every widget near.
 */
export function useNearViewport(ref, margin = "300px", force = false) {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined")
  useEffect(() => {
    if (near || force || !ref.current) return undefined
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setNear(true)
        observer.disconnect()
      }
    }, { rootMargin: `${margin} 0px` })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [near, force, ref, margin])
  return near || force
}
