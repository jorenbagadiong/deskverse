"use client"

import { useState } from "react"
import Link from "next/link"
import {
  AlertCircle,
  ArrowUpRight,
  Clapperboard,
  ListOrdered,
  PanelRightOpen,
  X,
} from "lucide-react"

import { StatusBadge } from "@/components/employees/status-badge"
import { Button } from "@/components/ui/button"
import { roleLine, type StatusCardModel } from "@/lib/office-status-card"
import { cn } from "@/lib/utils"

import { ModeTag } from "./mode-tag"
import { PicksDialog } from "./picks-dialog"
import { PixelPortrait } from "./pixel-portrait"
import { ScriptDialog } from "./script-dialog"

/**
 * The status card (DV-002C): pinned beside the selected employee and
 * following them while they walk (the canvas writes --card-x/--card-y each
 * frame); a bottom sheet below 768 px. One at a time; Escape, the close
 * button or a click on empty floor closes it. "More" opens the detail
 * drawer (Phase 3). It reads the same view-model as the detail panel, so the
 * two never disagree.
 */
export function StatusCard({
  model,
  updatedAt = null,
  ref,
  onClose,
  detailsOpen = false,
  onMore,
  moreRef,
  docked = false,
  occludes = false,
  compact = false,
}: {
  /**
   * 768–1279 px: a narrower card without Recent, progress, location or links
   * (the drawer has them); it keeps the status, Right now, needs-you, the
   * ticket and More.
   */
  compact?: boolean
  /** Below 768 px the card is a bottom sheet the camera keeps clear of. */
  occludes?: boolean
  model: StatusCardModel
  /** Live mode: the last update's time, shown on the Live tag. */
  updatedAt?: string | null
  ref: React.Ref<HTMLElement>
  onClose: () => void
  /** Whether the detail drawer is open (the More button's state). */
  detailsOpen?: boolean
  onMore?: () => void
  /** Focus returns here when the drawer closes. */
  moreRef?: React.Ref<HTMLButtonElement>
  /** Floor plan: no character to stand beside, so it sits in the side column. */
  docked?: boolean
}) {
  const titleId = `status-card-${model.id}`
  const [picksOpen, setPicksOpen] = useState(false)
  const [scriptOpen, setScriptOpen] = useState(false)
  return (
    <section
      ref={ref}
      role="region"
      aria-labelledby={titleId}
      data-status-card={model.id}
      data-occluder={occludes ? "bottom" : docked ? "right" : undefined}
      data-compact={compact ? "" : undefined}
      className={cn(
        compact ? "w-60 gap-2" : "w-72 gap-3",
        "z-20 flex flex-col rounded-2xl bg-card/95 p-3 text-card-foreground shadow-raised ring-1 ring-border backdrop-blur",
        docked
          ? "pointer-events-auto relative max-h-full overflow-y-auto"
          : // Pinned beside the employee (the canvas updates the position).
            "absolute top-0 left-0 translate-x-(--card-x) translate-y-(--card-y)",
        // Bottom sheet below 768 px, above the bottom tab bar.
        "max-md:inset-x-2 max-md:top-auto max-md:bottom-18 max-md:max-h-[55%] max-md:w-auto max-md:translate-x-0 max-md:translate-y-0 max-md:overflow-y-auto",
        "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95",
      )}
    >
      <header className="flex items-start gap-2.5">
        <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface-sunken ring-1 ring-border">
          <PixelPortrait id={model.id} className="size-10" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="leading-tight font-semibold">
            {model.name}
          </h2>
          <p
            data-card-role=""
            className="truncate text-xs text-muted-foreground"
          >
            {roleLine(model)}
          </p>
          <StatusBadge
            status={model.status}
            detail={model.statusDetail}
            className="mt-1"
          />
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Close ${model.name}'s status card`}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </header>

      {model.needsYou ? (
        <p className="flex items-start gap-2 rounded-lg bg-destructive/10 p-2 text-sm text-destructive ring-1 ring-destructive/30">
          <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {model.needsYou}
        </p>
      ) : null}

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            Right now
          </h3>
          {compact ? null : <ModeTag mode={model.mode} updatedAt={updatedAt} />}
        </div>
        <p data-card-right-now="" className="text-sm">
          {model.rightNow}
        </p>
        {compact ? null : (
          <p data-card-location="" className="text-xs text-muted-foreground">
            {model.location}
          </p>
        )}
        {model.ticket ? (
          <Link
            href={model.ticket.href}
            data-card-ticket=""
            className="block truncate text-sm underline"
          >
            {model.ticket.reference} · {model.ticket.title}
          </Link>
        ) : model.mode === "demo" && !compact ? (
          <p className="text-xs text-muted-foreground">
            Demo data: no real ticket.
          </p>
        ) : null}
      </div>

      {model.progress && !compact ? (
        <div className="space-y-1">
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>{model.progress.label}</span>
            <span>
              {model.progress.count} / {model.progress.total}
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={model.progress.total}
            aria-valuenow={model.progress.count}
            className="h-1.5 overflow-hidden rounded-full bg-surface-sunken"
          >
            <div
              className="h-full bg-primary"
              style={{
                width: `${(model.progress.count / Math.max(1, model.progress.total)) * 100}%`,
              }}
            />
          </div>
        </div>
      ) : null}

      {model.recent.length > 0 && !compact ? (
        <div className="space-y-1">
          <h3 className="text-xs font-medium text-muted-foreground">Recent</h3>
          <ol className="space-y-1 text-xs">
            {model.recent.map((r) => (
              <li key={r.id} className="leading-snug">
                {r.message}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {model.id === "scout" ? (
        <>
          <Button
            size="sm"
            variant="secondary"
            data-card-picks=""
            onClick={() => setPicksOpen(true)}
          >
            <ListOrdered aria-hidden="true" />
            Top picks
          </Button>
          <PicksDialog open={picksOpen} onOpenChange={setPicksOpen} />
        </>
      ) : null}

      {model.id === "quill" ? (
        <>
          <Button
            size="sm"
            variant="secondary"
            data-card-script=""
            onClick={() => setScriptOpen(true)}
          >
            <Clapperboard aria-hidden="true" />
            Latest script
          </Button>
          <ScriptDialog open={scriptOpen} onOpenChange={setScriptOpen} />
        </>
      ) : null}

      {(model.links.length > 0 && !compact) || onMore ? (
        <div className="flex flex-wrap gap-2">
          {onMore ? (
            <Button
              ref={moreRef}
              size="sm"
              variant={detailsOpen ? "secondary" : "default"}
              aria-expanded={detailsOpen}
              aria-controls="office-details"
              onClick={onMore}
            >
              <PanelRightOpen aria-hidden="true" />
              More
            </Button>
          ) : null}
          {(compact ? [] : model.links).map((l) => (
            <Button key={l.href} asChild size="sm" variant="outline">
              <Link href={l.href}>
                {l.label}
                <ArrowUpRight aria-hidden="true" />
              </Link>
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  )
}
