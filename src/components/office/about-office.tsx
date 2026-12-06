"use client"

import { Info } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { brand } from "@/config/brand"

/**
 * ⓘ "About this office": the page introduction, moved out of the layout so
 * the office can fill the window (DV-002C Phase 3).
 */
export function AboutOffice({
  container,
  className,
}: {
  /** Portal target (the office itself, so it shows in fullscreen too). */
  container?: HTMLElement | null
  className?: string
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="About this office"
          className={className}
        >
          <Info aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent container={container} aria-label="About this office">
        <AboutText />
      </PopoverContent>
    </Popover>
  )
}

/** The page introduction (also shown inside the phone "⋯" menu). */
export function AboutText() {
  return (
    <>
      <p className="text-eyebrow text-primary uppercase">
        DV-002C · Virtual office
      </p>
      <p className="mt-1 font-semibold">The {brand.name} office</p>
      <p className="mt-2 text-muted-foreground">
        Meet the seven-person team in {brand.name} HQ: everyone has a private
        glass-walled office, and the pantry, lounge and meeting room are down
        the hall. Click anyone to see what they&apos;re doing. Live mode shows
        what your tickets are really doing (read-only: the office never changes
        anything); Demo mode simulates a day at the office.
      </p>
      <p className="mt-2 text-muted-foreground">
        Drag to pan; scroll, pinch or use the buttons to zoom. Team and Activity
        panels collapse to give the office more room.
      </p>
    </>
  )
}
