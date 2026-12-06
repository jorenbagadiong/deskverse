"use client"

import { useEffect, useImperativeHandle, useRef, useState } from "react"

import type { EmployeeStatus } from "@/config/employee-status"
import {
  officeEmployees,
  type OfficeEmployeeId,
  type ViewMode,
} from "@/config/office"
import type { Insets } from "@/lib/office-art/camera"
import type { Theme } from "@/lib/office-art/palette"
import type { LiveStore } from "@/lib/office-live"
import type { Movement } from "@/lib/office-movement"
import type { FolderDrop, Habit } from "@/lib/office-simulation"
import { cn } from "@/lib/utils"

import { OfficeRenderer, type FrameInfo } from "./renderer"

/** Imperative camera API used by the DOM control buttons. */
export type CameraApi = {
  zoom: (direction: 1 | -1) => void
  reset: () => void
}

export type OfficeCanvasProps = {
  statuses: Record<OfficeEmployeeId, EmployeeStatus>
  movement: Record<OfficeEmployeeId, Movement>
  /** When each status last changed (performance.now() ms), read at draw time. */
  statusChangedAt: React.RefObject<Record<OfficeEmployeeId, number>>
  selectedId: OfficeEmployeeId | null
  view: ViewMode
  theme: Theme
  reducedMotion: boolean
  inboxCount: number
  /** Live mode: who waits for the owner ("!") or an earlier step (padlock). */
  waitingFor: Partial<Record<OfficeEmployeeId, "you" | "blocked">>
  habits: Partial<Record<OfficeEmployeeId, Habit>>
  drops: FolderDrop[]
  /** Follow handoffs: who the camera glides after, or null. */
  follow: OfficeEmployeeId | null
  /** Space the overlay panels take (CSS px); the camera uses the rest. */
  insets: Insets
  live: React.RefObject<LiveStore>
  cameraRef: React.Ref<CameraApi>
  onSelect: (id: OfficeEmployeeId | null) => void
  onArrive: (id: OfficeEmployeeId, routeId: number) => void
  /** Tooltip text for an employee (name is shown separately). */
  tooltipFor: (id: OfficeEmployeeId) => string
  /** The status card element, positioned beside the selected employee. */
  cardRef: React.RefObject<HTMLElement | null>
}

type Labels = Partial<Record<OfficeEmployeeId, HTMLSpanElement | null>>

const DRAG_THRESHOLD = 5
const WHEEL_STEP = 60

/**
 * The 2D office: a pixel-art canvas plus DOM overlays. Loaded with
 * next/dynamic (ssr: false) so the renderer chunk only loads on /office.
 * The canvas is decorative (aria-hidden); every action is in the DOM.
 */
export default function OfficeCanvas(props: OfficeCanvasProps) {
  const {
    statuses,
    movement,
    statusChangedAt,
    selectedId,
    view,
    theme,
    reducedMotion,
    inboxCount,
    waitingFor,
    habits,
    drops,
    follow,
    insets,
    live,
    cameraRef,
    onSelect,
    onArrive,
    tooltipFor,
    cardRef,
  } = props
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<OfficeRenderer | null>(null)
  const labels = useRef<Labels>({})
  const tooltip = useRef<HTMLDivElement>(null)
  const [hoveredId, setHoveredId] = useState<OfficeEmployeeId | null>(null)
  const hovered = useRef<OfficeEmployeeId | null>(null)
  const selected = useRef(selectedId)
  const callbacks = useRef({ onArrive, onSelect })

  useEffect(() => {
    callbacks.current = { onArrive, onSelect }
    selected.current = selectedId
    hovered.current = hoveredId
  })

  // Overlays follow the people on every drawn frame (no React state per frame).
  const placeOverlays = (info: FrameInfo) => {
    for (const e of officeEmployees) {
      const el = labels.current[e.id]
      const p = info.people[e.id]
      if (!el || !p) continue
      // Laid out by the renderer: nudged apart where nameplates would overlap.
      const at = info.labels[e.id]
      el.style.setProperty("opacity", p.visible && at ? "1" : "0")
      if (at)
        el.style.setProperty(
          "transform",
          `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`,
        )
    }
    const tip = tooltip.current
    const hoveredPerson = hovered.current ? info.people[hovered.current] : null
    if (tip) {
      if (hoveredPerson && hovered.current !== selected.current) {
        tip.style.setProperty("opacity", "1")
        tip.style.setProperty(
          "transform",
          `translate(-50%, -100%) translate(${hoveredPerson.x.toFixed(1)}px, ${(hoveredPerson.top - 18).toFixed(1)}px)`,
        )
      } else tip.style.setProperty("opacity", "0")
    }
    const card = cardRef.current
    const person = selected.current ? info.people[selected.current] : null
    if (card && person) {
      // Beside the employee; flips sides near the edge, stays inside the view.
      // Within the free area between the panels.
      const w = card.offsetWidth
      const h = card.offsetHeight
      const gap = 14 * Math.max(1, info.zoom / 2)
      const left = info.insets.left + 8
      const right = info.width - info.insets.right - 8
      const top = info.insets.top + 8
      const bottom = info.height - info.insets.bottom - 8
      // Beside them (right, else left); if neither side has room, above or
      // below them instead, so the card never covers the character.
      let x = person.x + gap
      let y = person.top - 10
      if (x + w > right) x = person.x - gap - w
      if (x < left) {
        x = person.x - w / 2
        y =
          person.top - 12 - h >= top
            ? person.top - 12 - h
            : person.y + 26 * Math.max(1, info.zoom / 2)
      }
      x = Math.max(left, Math.min(right - w, x))
      y = Math.max(top, Math.min(bottom - h, y))
      card.style.setProperty("--card-x", `${x.toFixed(1)}px`)
      card.style.setProperty("--card-y", `${y.toFixed(1)}px`)
      card.dataset.side = x < person.x ? "left" : "right"
    }
  }
  const placeRef = useRef(placeOverlays)
  useEffect(() => {
    placeRef.current = placeOverlays
  })

  // Create the renderer once.
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const r = new OfficeRenderer(el, live.current, {
      onArrive: (id, routeId) => callbacks.current.onArrive(id, routeId),
      onFrame: (info) => placeRef.current(info),
    })
    renderer.current = r
    ;(window as unknown as { __deskverseOffice?: unknown }).__deskverseOffice =
      r.stats
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      r.resize(width, height, window.devicePixelRatio)
    })
    if (host.current) observer.observe(host.current)
    return () => {
      observer.disconnect()
      r.destroy()
      renderer.current = null
    }
  }, [live])

  useEffect(() => {
    renderer.current?.setTheme(theme)
  }, [theme])

  // The nameplates' real sizes feed the renderer's label layout.
  useEffect(() => {
    const sizes = Object.fromEntries(
      officeEmployees.flatMap((e) => {
        const el = labels.current[e.id]
        return el ? [[e.id, { w: el.offsetWidth, h: el.offsetHeight }]] : []
      }),
    )
    renderer.current?.setLabelSizes(sizes)
  }, [selectedId])

  useEffect(() => {
    renderer.current?.update({
      statuses,
      movement,
      statusChangedAt: statusChangedAt.current,
      selectedId,
      hoveredId,
      view,
      reducedMotion,
      inboxCount,
      waitingFor,
      habits,
      drops,
      follow,
    })
  }, [
    statuses,
    movement,
    statusChangedAt,
    selectedId,
    hoveredId,
    view,
    reducedMotion,
    inboxCount,
    waitingFor,
    habits,
    drops,
    follow,
  ])

  useEffect(() => {
    renderer.current?.setInsets(insets)
  }, [insets])

  useImperativeHandle(
    cameraRef,
    () => ({
      zoom: (direction) => renderer.current?.zoom(direction),
      reset: () => renderer.current?.reset(),
    }),
    [],
  )

  // ── Pointer input: drag to pan, wheel / pinch to zoom, click to select ────
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const pinch = useRef<number | null>(null)
  const wheel = useRef(0)

  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const rect = canvas.current!.getBoundingClientRect()
    return [e.clientX - rect.left, e.clientY - rect.top]
  }

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const [x, y] = local(e)
    pointers.current.set(e.pointerId, { x, y })
    if (pointers.current.size === 1) drag.current = { x, y, moved: false }
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      pinch.current = Math.hypot(a.x - b.x, a.y - b.y)
      if (drag.current) drag.current.moved = true
    }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [x, y] = local(e)
    const r = renderer.current
    if (!r) return
    const known = pointers.current.get(e.pointerId)
    if (known) {
      if (pointers.current.size === 2 && pinch.current) {
        pointers.current.set(e.pointerId, { x, y })
        const [a, b] = [...pointers.current.values()]
        const distance = Math.hypot(a.x - b.x, a.y - b.y)
        const ratio = distance / pinch.current
        if (ratio > 1.35 || ratio < 0.74) {
          r.zoom(ratio > 1 ? 1 : -1, [(a.x + b.x) / 2, (a.y + b.y) / 2])
          pinch.current = distance
        }
        return
      }
      const d = drag.current
      if (d && (d.moved || Math.hypot(x - d.x, y - d.y) > DRAG_THRESHOLD)) {
        d.moved = true
        r.panBy(x - known.x, y - known.y)
      }
      pointers.current.set(e.pointerId, { x, y })
      return
    }
    if (e.pointerType === "mouse") {
      const id = r.hitTest(x, y)
      if (id !== hovered.current) {
        hovered.current = id
        setHoveredId(id)
      }
    }
  }

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinch.current = null
    if (pointers.current.size > 0) return
    drag.current = null
    if (d && !d.moved) {
      const [x, y] = local(e)
      callbacks.current.onSelect(renderer.current?.hitTest(x, y) ?? null)
    }
  }

  const onPointerLeave = () => {
    if (hovered.current) {
      hovered.current = null
      setHoveredId(null)
    }
  }

  // The office fills the window and the page never scrolls (DV-002C Phase
  // 3), so the wheel zooms one whole step at a time: plain, Ctrl/Cmd + wheel
  // and trackpad pinches (which arrive as Ctrl + wheel) alike. A non-passive
  // listener keeps the browser from zooming the page instead.
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      wheel.current += e.deltaY
      if (Math.abs(wheel.current) < WHEEL_STEP) return
      const rect = el.getBoundingClientRect()
      renderer.current?.zoom(wheel.current < 0 ? 1 : -1, [
        e.clientX - rect.left,
        e.clientY - rect.top,
      ])
      wheel.current = 0
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  return (
    <div ref={host} className="relative h-full w-full overflow-hidden">
      <canvas
        ref={canvas}
        aria-hidden="true"
        data-testid="office-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerLeave}
        className={cn(
          "absolute inset-0 h-full w-full touch-none [image-rendering:pixelated]",
          hoveredId ? "cursor-pointer" : "cursor-grab active:cursor-grabbing",
        )}
      />

      {/* Decorative nameplates and tooltip (the DOM list carries the names). */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        {officeEmployees.map((employee) => (
          <span
            key={employee.id}
            data-nameplate={employee.id}
            ref={(el) => {
              labels.current[employee.id] = el
            }}
            className={cn(
              "absolute top-0 left-0 rounded-full px-1.5 py-px text-[10px] leading-4 font-semibold whitespace-nowrap opacity-0 shadow-flat ring-1 select-none",
              employee.id === selectedId
                ? "z-20 bg-primary text-primary-foreground ring-primary"
                : employee.id === hoveredId
                  ? "z-10 bg-surface text-foreground ring-primary/60"
                  : "bg-surface/90 text-foreground ring-border",
            )}
          >
            {employee.name}
          </span>
        ))}
        <div
          ref={tooltip}
          data-office-tooltip=""
          className="absolute top-0 left-0 max-w-56 rounded-lg bg-popover px-2.5 py-1.5 text-xs text-popover-foreground opacity-0 shadow-raised ring-1 ring-border transition-opacity motion-reduce:transition-none"
        >
          {hoveredId ? (
            <>
              <span className="block font-semibold">
                {officeEmployees.find((e) => e.id === hoveredId)?.name}
              </span>
              <span className="block text-muted-foreground">
                {tooltipFor(hoveredId)}
              </span>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
