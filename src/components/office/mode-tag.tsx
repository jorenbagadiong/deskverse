import { Radio } from "lucide-react"

import type { OfficeMode } from "@/lib/office-simulation"
import { cn } from "@/lib/utils"

import { SimulatedTag } from "./simulated-tag"

const clock = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
})

/**
 * Where the statuses come from: "Simulated" in Demo mode, "Live" with the
 * time of the last update in Live mode (DV-002C Phase 2).
 */
export function ModeTag({
  mode,
  updatedAt,
  className,
  compact = false,
}: {
  /** Phones: just "Live"; the update time stays for screen readers. */
  compact?: boolean
  mode: OfficeMode
  /** The last Live response's time (ISO), or null before the first one. */
  updatedAt: string | null
  className?: string
}) {
  if (mode === "demo") return <SimulatedTag className={className} />
  return (
    <span
      data-live-tag=""
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-full bg-primary/12 px-2 text-[11px] font-medium whitespace-nowrap text-primary ring-1 ring-primary/35 ring-inset",
        className,
      )}
    >
      <Radio aria-hidden="true" className="size-3" />
      Live
      <span
        className={compact ? "sr-only" : "font-normal text-muted-foreground"}
      >
        {updatedAt ? (
          <>
            · updated{" "}
            <time dateTime={updatedAt}>
              {clock.format(new Date(updatedAt))}
            </time>
          </>
        ) : (
          "· connecting…"
        )}
      </span>
    </span>
  )
}
