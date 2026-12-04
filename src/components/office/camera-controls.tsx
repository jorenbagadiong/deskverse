"use client"

import { Undo2, ZoomIn, ZoomOut } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { CameraApi } from "./canvas/office-canvas"

/**
 * Button alternative to the drag, wheel and pinch camera gestures: whole-step
 * zoom and an exact reset. There is no rotation: flat sprites have one angle.
 */
export function CameraControls({
  camera,
  className,
}: {
  camera: React.RefObject<CameraApi | null>
  className?: string
}) {
  return (
    <div
      role="toolbar"
      aria-label="Camera"
      className={cn(
        "flex items-center gap-1 rounded-xl bg-surface/90 p-1 shadow-raised ring-1 ring-border backdrop-blur",
        className,
      )}
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom in"
        onClick={() => camera.current?.zoom(1)}
      >
        <ZoomIn aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom out"
        onClick={() => camera.current?.zoom(-1)}
      >
        <ZoomOut aria-hidden="true" />
      </Button>
      <Button variant="ghost" size="sm" onClick={() => camera.current?.reset()}>
        <Undo2 aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">Reset view</span>
      </Button>
    </div>
  )
}
