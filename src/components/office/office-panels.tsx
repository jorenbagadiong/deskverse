"use client"

import { useEffect, useState } from "react"
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  Users,
  X,
} from "lucide-react"

import { statusIcons } from "@/components/employees/status-badge"
import { Button } from "@/components/ui/button"
import { statusMeta, type EmployeeStatus } from "@/config/employee-status"
import { officeEmployees, type OfficeEmployeeId } from "@/config/office"
import { NO_INSETS, sameInsets, type Insets } from "@/lib/office-art/camera"
import { cn } from "@/lib/utils"

import { PixelPortrait } from "./pixel-portrait"

/**
 * The full-screen office's overlay panels (DV-002C Phase 3): DOM over the
 * canvas, like a game's interface. Panels use the app's card surface at 95%
 * opacity: translucent, with text contrast kept over the busiest part of the
 * office. No backdrop blur on these large panels: re-blurring them over a
 * moving canvas every frame halved the walking frame rate (30 fps instead of
 * 60) without a GPU. Small chips keep their blur, as before.
 */
export const panelSurface =
  "bg-card/95 text-card-foreground ring-1 ring-border shadow-raised"

/** Entrance animation, only when motion is allowed. */
const enter = (side: "left" | "right" | "bottom") =>
  cn(
    "motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in-0",
    side === "left" && "motion-safe:slide-in-from-left-3",
    side === "right" && "motion-safe:slide-in-from-right-3",
    side === "bottom" && "motion-safe:slide-in-from-bottom-4",
  )

/** A side panel with a title row and a collapse button. */
export function SidePanel({
  label,
  side,
  onCollapse,
  collapseLabel,
  actions,
  children,
  className,
  id,
}: {
  label: string
  side: "left" | "right"
  onCollapse?: () => void
  collapseLabel?: string
  actions?: React.ReactNode
  children: React.ReactNode
  className?: string
  id?: string
}) {
  return (
    <aside
      id={id}
      aria-label={label}
      data-occluder={side}
      data-panel={label.toLowerCase()}
      className={cn(
        "pointer-events-auto relative flex max-h-full min-h-0 w-[19rem] flex-col overflow-hidden rounded-2xl",
        panelSurface,
        enter(side),
        className,
      )}
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-3">{children}</div>
      {onCollapse ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={collapseLabel ?? `Collapse ${label}`}
          aria-expanded={true}
          data-panel-toggle={label.toLowerCase()}
          onClick={onCollapse}
          className="absolute top-2.5 right-2.5"
        >
          {side === "left" ? (
            <ChevronLeft aria-hidden="true" />
          ) : (
            <ChevronRight aria-hidden="true" />
          )}
        </Button>
      ) : null}
      {actions}
    </aside>
  )
}

/**
 * The Team panel collapsed: a narrow strip of pixel portraits with status
 * icons (shape, not just a color dot); the top button expands it again.
 */
export function TeamStrip({
  statuses,
  selectedId,
  onSelect,
  onExpand,
}: {
  statuses: Record<OfficeEmployeeId, EmployeeStatus>
  selectedId: OfficeEmployeeId | null
  onSelect: (id: OfficeEmployeeId) => void
  onExpand: () => void
}) {
  return (
    <aside
      aria-label="Team"
      data-occluder="left"
      data-panel="team"
      data-collapsed=""
      className={cn(
        "pointer-events-auto flex max-h-full min-h-0 w-14 flex-col items-center gap-1 overflow-y-auto rounded-2xl p-1.5",
        panelSurface,
        enter("left"),
      )}
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Expand Team"
        aria-expanded={false}
        data-panel-toggle="team"
        onClick={onExpand}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
      <ul className="flex flex-col gap-1">
        {officeEmployees.map((e) => {
          const status = statuses[e.id]
          const Icon = statusIcons[status]
          return (
            <li key={e.id}>
              <button
                type="button"
                aria-label={`${e.name}: ${statusMeta[status].label}`}
                aria-pressed={selectedId === e.id}
                title={`${e.name} · ${statusMeta[status].label}`}
                onClick={() => onSelect(e.id)}
                className={cn(
                  "relative grid size-10 place-items-center rounded-xl bg-surface-sunken ring-1 ring-border focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  selectedId === e.id && "ring-2 ring-primary",
                )}
              >
                <PixelPortrait id={e.id} className="size-8" />
                <span
                  data-strip-status={status}
                  className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-card ring-1 ring-border"
                >
                  <Icon
                    aria-hidden="true"
                    className={cn("size-3", STATUS_TEXT[status])}
                  />
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </aside>
  )
}

/* Full class strings so Tailwind can detect them. */
const STATUS_TEXT: Record<EmployeeStatus, string> = {
  idle: "text-status-idle",
  working: "text-status-working",
  waiting: "text-status-waiting",
  completed: "text-status-completed",
  failed: "text-status-failed",
}

/** The Activity panel collapsed: an icon with the unread count. */
export function ActivityToggle({
  unread,
  onExpand,
}: {
  unread: number
  onExpand: () => void
}) {
  return (
    <aside
      aria-label="Activity"
      data-occluder="right"
      data-panel="activity"
      data-collapsed=""
      className={cn(
        "pointer-events-auto self-start rounded-2xl p-1.5",
        panelSurface,
        enter("right"),
      )}
    >
      <Button
        variant="ghost"
        size="icon"
        aria-label={
          unread > 0 ? `Expand Activity (${unread} new)` : "Expand Activity"
        }
        aria-expanded={false}
        data-panel-toggle="activity"
        onClick={onExpand}
        className="relative"
      >
        <Activity aria-hidden="true" />
        {unread > 0 ? (
          <span
            data-unread=""
            aria-hidden="true"
            className="absolute -top-1 -right-1 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
          >
            {unread > 9 ? "9+" : unread}
          </span>
        ) : null}
      </Button>
    </aside>
  )
}

/** Narrow screens: a bottom sheet above the tab bar. */
export function BottomSheet({
  label,
  id,
  onClose,
  children,
}: {
  label: string
  id?: string
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <aside
      id={id}
      aria-label={label}
      data-occluder="bottom"
      data-sheet={label.toLowerCase()}
      className={cn(
        "pointer-events-auto absolute inset-x-2 bottom-18 z-30 flex max-h-[60%] flex-col overflow-hidden rounded-2xl",
        panelSurface,
        enter("bottom"),
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h2 className="text-sm font-semibold">{label}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Close ${label}`}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">{children}</div>
    </aside>
  )
}

export type SheetKind = "team" | "activity" | "rooms"

/** Narrow screens: Team · Activity · Rooms, each opening a bottom sheet. */
export function BottomTabs({
  open,
  onOpen,
  unread,
}: {
  open: SheetKind | null
  onOpen: (sheet: SheetKind | null) => void
  unread: number
}) {
  const tabs: { kind: SheetKind; label: string; Icon: typeof Users }[] = [
    { kind: "team", label: "Team", Icon: Users },
    { kind: "activity", label: "Activity", Icon: Activity },
    { kind: "rooms", label: "Rooms", Icon: LayoutGrid },
  ]
  return (
    <nav
      aria-label="Office panels"
      data-occluder="bottom"
      className={cn(
        "pointer-events-auto grid grid-cols-3 gap-1 rounded-2xl p-1",
        panelSurface,
      )}
    >
      {tabs.map(({ kind, label, Icon }) => (
        <button
          key={kind}
          type="button"
          aria-expanded={open === kind}
          aria-controls={`office-sheet-${kind}`}
          onClick={() => onOpen(open === kind ? null : kind)}
          className={cn(
            "relative flex h-11 flex-col items-center justify-center rounded-xl text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            open === kind
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-muted",
          )}
        >
          <Icon aria-hidden="true" className="size-4" />
          {label}
          {kind === "activity" && unread > 0 ? (
            <span
              aria-hidden="true"
              className="absolute top-1 right-[calc(50%-1.5rem)] grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] text-primary-foreground"
            >
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
        </button>
      ))}
    </nav>
  )
}

/**
 * The space overlay panels take on each side of the office (CSS px),
 * measured from every visible `[data-occluder]` element inside `root`. The
 * camera frames and focuses in the free area between them.
 */
export function useOccluderInsets(
  root: React.RefObject<HTMLElement | null>,
  /** Anything that adds, removes or resizes a panel. */
  layoutKey: string,
): Insets {
  const [insets, setInsets] = useState<Insets>(NO_INSETS)
  useEffect(() => {
    const el = root.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      const next = { ...NO_INSETS }
      for (const node of el.querySelectorAll<HTMLElement>("[data-occluder]")) {
        const b = node.getBoundingClientRect()
        if (b.width === 0 || b.height === 0) continue
        const side = node.dataset.occluder
        if (side === "left") next.left = Math.max(next.left, b.right - r.left)
        if (side === "right")
          next.right = Math.max(next.right, r.right - b.left)
        if (side === "top") next.top = Math.max(next.top, b.bottom - r.top)
        if (side === "bottom")
          next.bottom = Math.max(next.bottom, r.bottom - b.top)
      }
      const rounded = {
        top: Math.round(next.top),
        right: Math.round(next.right),
        bottom: Math.round(next.bottom),
        left: Math.round(next.left),
      }
      setInsets((prev) => (sameInsets(prev, rounded) ? prev : rounded))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    for (const node of el.querySelectorAll<HTMLElement>("[data-occluder]"))
      observer.observe(node)
    measure()
    return () => observer.disconnect()
  }, [root, layoutKey])
  return insets
}
