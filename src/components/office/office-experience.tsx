"use client"

import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import dynamic from "next/dynamic"
import { useTheme } from "next-themes"
import {
  Building2,
  LoaderCircle,
  Map as MapIcon,
  Maximize,
  Minimize,
  X,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  getOfficeEmployee,
  OFFICE_EMPLOYEE_IDS,
  type OfficeEmployeeId,
  type RoomId,
  type ViewMode,
} from "@/config/office"
import { useFullscreen } from "@/hooks/use-fullscreen"
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion"
import {
  createLiveStore,
  liveLocation,
  liveRoom,
  type LiveStore,
} from "@/lib/office-live"
import {
  locationLabel,
  movementOptions,
  roomOf,
  type DestinationOption,
} from "@/lib/office-movement"
import {
  createInitialOfficeState,
  officeReducer,
} from "@/lib/office-simulation"
import { statusCardModel, tooltipLine } from "@/lib/office-status-card"
import { cn } from "@/lib/utils"

import { ActivityFeed } from "./activity-feed"
import { CameraControls } from "./camera-controls"
import type { CameraApi } from "./canvas/office-canvas"
import { EmployeeDetails } from "./employee-details"
import { EmployeeList } from "./employee-list"
import { OfficeMap } from "./office-map"
import { RoomSwitcher } from "./room-switcher"
import { SceneErrorBoundary } from "./scene-error-boundary"
import { SimulatedTag } from "./simulated-tag"
import { StatusCard } from "./status-card"

// The canvas renderer lives in its own chunk, loaded only in the browser.
const OfficeCanvas = dynamic(() => import("./canvas/office-canvas"), {
  ssr: false,
  loading: () => <OfficeLoading />,
})

type Display = "office" | "plan"

/** How often free roam considers getting someone up (or moving them on). */
export const WANDER_INTERVAL_MS = 4000

export function OfficeExperience() {
  const [state, dispatch] = useReducer(officeReducer, undefined, () =>
    // Free roam is on: idle colleagues get up with a purpose.
    createInitialOfficeState({ wander: true }),
  )
  // Live, per-frame positions written by the canvas (a mutable Map, not React state).
  const [live] = useState<React.RefObject<LiveStore>>(() => ({
    current: createLiveStore(createInitialOfficeState().movement),
  }))
  const [display, setDisplay] = useState<Display>("office")
  const camera = useRef<CameraApi>(null)
  const viewport = useRef<HTMLElement>(null)
  const card = useRef<HTMLElement>(null)
  const fullscreen = useFullscreen(viewport)
  const reducedMotion = usePrefersReducedMotion()
  const { resolvedTheme } = useTheme()
  const showOffice = display === "office"

  // When each status last changed (drives the short completion celebration).
  const statusChangedAt = useRef(
    Object.fromEntries(OFFICE_EMPLOYEE_IDS.map((id) => [id, -1e9])) as Record<
      OfficeEmployeeId,
      number
    >,
  )
  const lastStatuses = useRef(state.statuses)
  useEffect(() => {
    for (const id of OFFICE_EMPLOYEE_IDS)
      if (lastStatuses.current[id] !== state.statuses[id])
        statusChangedAt.current[id] = performance.now()
    lastStatuses.current = state.statuses
  }, [state.statuses])

  /** Where someone is right now: the canvas's live reading, else the reducer's. */
  const roomNow = (id: OfficeEmployeeId): RoomId | null =>
    showOffice && live.current.has(id)
      ? liveRoom(live.current, id)
      : roomOf(state.movement[id])
  const from = (id: OfficeEmployeeId) =>
    showOffice ? liveLocation(live.current, id) : undefined

  const select = useCallback(
    (id: OfficeEmployeeId | null) =>
      dispatch({
        type: "select",
        id,
        room: id
          ? live.current.has(id)
            ? liveRoom(live.current, id)
            : undefined
          : undefined,
      }),
    [live],
  )
  const setView = (view: ViewMode) =>
    dispatch({
      type: "setView",
      view,
      selectedRoom: state.selectedId ? roomNow(state.selectedId) : undefined,
    })

  // The floor plan doesn't animate walks, so moves there are instant.
  const instant = reducedMotion || !showOffice
  const move = (id: OfficeEmployeeId, option: DestinationOption["kind"]) => {
    if (option === "stop") {
      const at = from(id)
      if (at) dispatch({ type: "stop", id, at })
      return
    }
    dispatch({ type: "goTo", id, destination: option, from: from(id), instant })
  }

  const onArrive = useCallback(
    (id: OfficeEmployeeId, routeId: number) =>
      dispatch({ type: "arrive", id, routeId }),
    [],
  )
  // Free roam: idle colleagues get up for coffee, a game, a chat or the window.
  useEffect(() => {
    if (!state.wander) return
    const timer = window.setInterval(
      () => dispatch({ type: "ambientTick", instant }),
      WANDER_INTERVAL_MS,
    )
    return () => window.clearInterval(timer)
  }, [state.wander, instant])

  const selectedId = state.selectedId
  const selectedStatus = selectedId ? state.statuses[selectedId] : null
  const model = selectedId ? statusCardModel(state, selectedId) : null

  // Escape closes the status card (one card at a time).
  useEffect(() => {
    if (!selectedId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (target?.closest("input, textarea, select, [role=dialog]")) return
      select(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [selectedId, select])

  const tooltipFor = (id: OfficeEmployeeId) =>
    tooltipLine(statusCardModel(state, id))
  const inboxCount = OFFICE_EMPLOYEE_IDS.filter(
    (id) => state.statuses[id] === "waiting",
  ).length

  const plan = (notice?: string) => (
    <OfficeMap
      statuses={state.statuses}
      movement={state.movement}
      selectedId={selectedId}
      onSelect={select}
      notice={notice}
    />
  )

  return (
    <div className="flex flex-col gap-4">
      <section
        ref={viewport}
        aria-label="Office view"
        aria-describedby="office-view-help"
        data-fullscreen={fullscreen.active ? "" : undefined}
        className={cn(
          "relative w-full overflow-hidden bg-[radial-gradient(ellipse_at_top,var(--surface-raised),var(--background)_75%)]",
          fullscreen.active
            ? "h-dvh"
            : "h-[clamp(22rem,78dvh,56rem)] rounded-2xl ring-1 ring-border",
        )}
      >
        <p id="office-view-help" className="sr-only">
          {showOffice
            ? "Pixel-art office seen from above at an angle: seven private glass-walled offices, a meeting room, pantry, gaming and rest lounge and reception around a hallway. Drag to pan, scroll or pinch to zoom, and click someone to see what they are doing. Use the room buttons to focus a room. Every action is also available from the employee list and detail panel below."
            : "Floor plan of the office with one button per employee in their own office, and who is in each room."}
        </p>
        <ul className="sr-only" aria-label="Rooms and door plaques">
          {OFFICE_EMPLOYEE_IDS.map((id) => (
            <li key={id}>{getOfficeEmployee(id).plaque}</li>
          ))}
          <li>MEETING ROOM</li>
          <li>PANTRY</li>
          <li>LOUNGE</li>
          <li>RECEPTION</li>
        </ul>

        {showOffice ? (
          <SceneErrorBoundary
            fallback={plan(
              "The office couldn't be drawn on this device, so here's the floor plan.",
            )}
          >
            <OfficeCanvas
              statuses={state.statuses}
              movement={state.movement}
              statusChangedAt={statusChangedAt}
              selectedId={selectedId}
              view={state.view}
              theme={resolvedTheme === "light" ? "light" : "dark"}
              reducedMotion={reducedMotion}
              inboxCount={inboxCount}
              live={live}
              cameraRef={camera}
              onSelect={select}
              onArrive={onArrive}
              tooltipFor={tooltipFor}
              cardRef={card}
            />
          </SceneErrorBoundary>
        ) : (
          plan()
        )}

        {showOffice && model ? (
          <StatusCard model={model} ref={card} onClose={() => select(null)} />
        ) : null}

        {/* Overlays: kept to the edges so they never cover the team */}
        <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col items-start gap-2">
            <SimulatedTag className="pointer-events-auto bg-surface/90 backdrop-blur" />
            {fullscreen.active && selectedId ? (
              <p className="pointer-events-auto max-w-full truncate rounded-lg bg-surface/90 px-2.5 py-1 text-xs ring-1 ring-border backdrop-blur">
                <span className="font-semibold">
                  {getOfficeEmployee(selectedId).name}
                </span>{" "}
                <span className="text-muted-foreground">
                  · {locationLabel(state.movement[selectedId])}
                </span>
              </p>
            ) : null}
          </div>
          <div className="flex items-start gap-2">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="Office display"
              value={display}
              onValueChange={(value) => {
                if (!value) return
                // The floor plan doesn't animate walks: finish any in progress.
                if (value === "plan")
                  for (const [id, m] of Object.entries(state.movement))
                    if (m.kind === "walking")
                      dispatch({
                        type: "arrive",
                        id: id as OfficeEmployeeId,
                        routeId: m.routeId,
                      })
                setDisplay(value as Display)
              }}
              className="pointer-events-auto bg-surface/90 backdrop-blur"
            >
              <ToggleGroupItem
                value="office"
                className="data-[state=on]:text-primary"
              >
                <Building2 aria-hidden="true" />
                Office
              </ToggleGroupItem>
              <ToggleGroupItem
                value="plan"
                className="data-[state=on]:text-primary"
              >
                <MapIcon aria-hidden="true" />
                Floor plan
              </ToggleGroupItem>
            </ToggleGroup>
            {fullscreen.supported ? (
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={
                  fullscreen.active ? "Exit fullscreen" : "Enter fullscreen"
                }
                aria-pressed={fullscreen.active}
                className="pointer-events-auto bg-surface/90 backdrop-blur"
                onClick={() =>
                  fullscreen.active ? fullscreen.exit() : fullscreen.enter()
                }
              >
                {fullscreen.active ? (
                  <Minimize aria-hidden="true" />
                ) : (
                  <Maximize aria-hidden="true" />
                )}
              </Button>
            ) : null}
          </div>
        </div>

        {fullscreen.error ? (
          <div
            role="status"
            className="absolute inset-x-3 top-14 z-30 mx-auto flex max-w-md items-start gap-2 rounded-lg bg-surface/95 p-3 text-sm shadow-raised ring-1 ring-border backdrop-blur"
          >
            <p className="flex-1">{fullscreen.error}</p>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Dismiss"
              onClick={fullscreen.dismissError}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        ) : null}

        {showOffice ? (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-end justify-between gap-2">
            <CameraControls camera={camera} className="pointer-events-auto" />
            <RoomSwitcher
              view={state.view}
              onChange={setView}
              className="pointer-events-auto"
            />
          </div>
        ) : null}
      </section>

      <div
        role="region"
        aria-label="Employees"
        className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_minmax(0,1fr)]"
      >
        <section
          aria-label="Team"
          className="flex min-w-0 flex-col gap-3 rounded-2xl bg-card p-4 text-card-foreground shadow-flat ring-1 ring-border"
        >
          <EmployeeList
            statuses={state.statuses}
            movement={state.movement}
            selectedId={selectedId}
            onSelect={select}
          />
          <label className="flex items-center justify-between gap-3 border-t border-border pt-3 text-sm">
            <span>
              <span className="block font-medium">Free roam</span>
              <span className="block text-xs text-muted-foreground">
                Idle colleagues get up for coffee, a game, a chat or the window,
                then head back. Working colleagues stay at their desk.
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={state.wander}
              onChange={(e) =>
                dispatch({ type: "setWander", on: e.target.checked })
              }
              className="size-4 accent-primary"
            />
          </label>
        </section>
        <EmployeeDetails
          selectedId={selectedId}
          status={selectedStatus}
          model={model}
          movement={selectedId ? state.movement[selectedId] : null}
          moveOptions={
            selectedId && selectedStatus
              ? movementOptions(selectedId, selectedStatus, state.movement)
              : []
          }
          onMove={(option) => {
            if (selectedId) move(selectedId, option)
          }}
          onSetStatus={(status) => {
            if (selectedId)
              dispatch({
                type: "setStatus",
                id: selectedId,
                status,
                from: from(selectedId),
                instant,
              })
          }}
          onClose={() => select(null)}
        />
        <div className="min-w-0 md:col-span-2 xl:col-span-1">
          <ActivityFeed entries={state.activity} />
        </div>
      </div>
    </div>
  )
}

function OfficeLoading() {
  return (
    <div className="grid h-full place-items-center text-sm text-muted-foreground">
      <span className="inline-flex items-center gap-2">
        <LoaderCircle
          aria-hidden="true"
          className="size-4 animate-spin motion-reduce:animate-none"
        />
        Loading the office…
      </span>
    </div>
  )
}
