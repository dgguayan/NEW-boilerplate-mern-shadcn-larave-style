import { cn } from "@/lib/utils"

/** An on/off switch; pair it with a visible <label htmlFor={id}>. */
export function Switch({ id, checked, onChange, disabled, label }) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative h-5 w-9 shrink-0 rounded-full border outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40", checked ? "border-primary bg-primary" : "bg-muted")}
    >
      <span className={cn("absolute top-0.5 size-3.5 rounded-full bg-background shadow transition-[left]", checked ? "left-[1.15rem]" : "left-0.5")} />
    </button>
  )
}
