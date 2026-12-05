"use client"

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import dynamic from "next/dynamic"
import { useTheme } from "next-themes"
import {
  Building2,
  FlaskConical,
  LoaderCircle,
  Map as MapIcon,
  Maximize,
  Minimize,
  Radio,
  ServerOff,
  X,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { statusMeta } from "@/config/employee-status"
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
import { defaultFreeRoam, type OfficeLiveState } from "@/lib/office-live-state"
import {
  locationLabel,
  movementOptions,
  roomOf,
  type DestinationOption,
} from "@/lib/office-movement"
import {
  createInitialOfficeState,
  officeReducer,
  type LiveLocations,
  type OfficeMode,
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
import { ModeTag } from "./mode-tag"
import { SceneErrorBoundary } from "./scene-error-boundary"
import { StatusCard } from "./status-card"
import { useOfficeLivePoll } from "./use-office-live"

// The canvas renderer lives in its own chunk, loaded only in the browser.
const OfficeCanvas = dynamic(() => import("./canvas/office-canvas"), {
  ssr: false,
  loading: () => <OfficeLoading />,
})

type Display = "office" | "plan"

/** How often free roam considers getting someone up (or moving them on). */
export const WANDER_INTERVAL_MS = 4000
/** How long a handoff walker waits at the next office before walking back. */
export const HANDOFF_PAUSE_MS = 1500
/** Seconds a finished employee celebrates before setting off (CELEBRATE_SECONDS). */
const CELEBRATE_MS = 3000

export function OfficeExperience() {
  const [state, dispatch] = useReducer(officeReducer, undefined, () =>
    // Live mode first (Demo if the database isn't reachable); free roam is on.
    createInitialOfficeState({ wander: true, mode: "live" }),
  )
  // Why the office fell back to Demo ("Database not running: showing demo").
  const [notice, setNotice] = useState<string | null>(null)
  // The polite live region's latest message (mode switches, live changes).
  const [announcement, setAnnouncement] = useState<{
    text: string
    key: string
  } | null>(null)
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
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  })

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
  /** Live positions of everyone (walkers are mid-corridor), for live actions. */
  const locations = (): LiveLocations | undefined =>
    showOffice
      ? Object.fromEntries(
          OFFICE_EMPLOYEE_IDS.map((id) => [id, liveLocation(live.current, id)]),
        )
      : undefined

  // An announcement holds until the selection changes or the owner acts in
  // the panel; then the selected employee's own line is read again.
  const selectionKey = String(state.selectedId)
  const announce = (text: string) =>
    setAnnouncement({ text, key: selectionKey })

  // Set once the owner picks a mode themselves (overrides ?mode=demo).
  const [modeChosen, setModeChosen] = useState(false)
  const switchMode = (mode: OfficeMode, reason: string | null = null) => {
    if (!reason) setModeChosen(true)
    dispatch({ type: "setMode", mode, from: locations(), instant })
    setNotice(reason)
    announce(
      reason ??
        (mode === "live"
          ? "Live mode: statuses come from your tickets."
          : "Demo mode: statuses are simulated."),
    )
  }

  // ?mode=demo opens straight in Demo mode (bookmarks, tests). Unknown (null)
  // until hydrated, so nothing is fetched before it's known.
  const demoParam = useSyncExternalStore(
    noSubscription,
    () => new URLSearchParams(window.location.search).get("mode") === "demo",
    () => null,
  )
  useEffect(() => {
    if (demoParam) dispatch({ type: "setMode", mode: "demo" })
  }, [demoParam])

  // Live mode: poll the read-only office endpoint while the page is visible.
  useOfficeLivePoll({
    active:
      state.mode === "live" &&
      demoParam !== null &&
      (demoParam === false || modeChosen),
    onState: (next: OfficeLiveState) => {
      const prev = stateRef.current.live
      dispatch({ type: "liveUpdate", state: next, from: locations(), instant })
      // Announce real changes only (not the first snapshot, not every poll).
      if (!prev) return
      const changed = OFFICE_EMPLOYEE_IDS.filter(
        (id) => prev.employees[id].status !== next.employees[id].status,
      )
      if (changed.length > 0)
        announce(
          changed
            .map(
              (id) =>
                `${getOfficeEmployee(id).name} is now ${statusMeta[next.employees[id].status].label.toLowerCase()}`,
            )
            .join(". ") + ".",
        )
    },
    onFallback: (reason) => switchMode("demo", reason),
  })

  // Decision 4: free roam starts off under reduced motion (in both modes),
  // until the owner flips the switch themselves.
  const roamTouched = useRef(false)
  useEffect(() => {
    if (!roamTouched.current)
      dispatch({ type: "setWander", on: defaultFreeRoam(reducedMotion) })
  }, [reducedMotion])

  // Handoff walks: celebrate, set off with the folder, wait at the door,
  // return. One timer per handoff phase; other handoffs never reset it (the
  // reducer ignores a timer whose handoff or phase has moved on).
  const handoffTimers = useRef(new Map<string, number>())
  useEffect(() => {
    const timers = handoffTimers.current
    for (const id of OFFICE_EMPLOYEE_IDS) {
      const h = state.handoffs[id]
      if (!h || h.phase === "out") continue
      const key = `${id}:${h.id}:${h.phase}`
      if (timers.has(key)) continue
      const depart = h.phase === "celebrating"
      timers.set(
        key,
        window.setTimeout(
          () => {
            timers.delete(key)
            dispatch({
              type: depart ? "handoffDepart" : "handoffReturn",
              id,
              handoff: h.id,
              from: liveLocation(live.current, id),
            })
          },
          depart ? CELEBRATE_MS : HANDOFF_PAUSE_MS,
        ),
      )
    }
  }, [state.handoffs, live])
  useEffect(() => {
    const timers = handoffTimers.current
    return () => {
      for (const t of timers.values()) window.clearTimeout(t)
      timers.clear()
    }
  }, [])
  const move = (id: OfficeEmployeeId, option: DestinationOption["kind"]) => {
    setAnnouncement(null)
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
  const isLive = state.mode === "live"
  // Live: the approval inbox's pending count; Demo: who is waiting.
  const inboxCount = isLive
    ? (state.live?.inbox.pending ?? 0)
    : OFFICE_EMPLOYEE_IDS.filter((id) => state.statuses[id] === "waiting")
        .length
  // Live: who needs the owner (worried face, "!" bubble). Keyed by content,
  // so a poll that changes nothing doesn't make the canvas draw a frame.
  const attentionKey = OFFICE_EMPLOYEE_IDS.filter(
    (id) => state.mode === "live" && !!state.live?.employees[id].needsYou,
  ).join(",")
  const attention = useMemo(
    () =>
      Object.fromEntries(
        attentionKey
          .split(",")
          .filter(Boolean)
          .map((id) => [id, true]),
      ) as Partial<Record<OfficeEmployeeId, boolean>>,
    [attentionKey],
  )
  const workerOffline = isLive && state.live?.worker.online === false
  const updatedAt = state.live?.generatedAt ?? null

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
            ? "Pixel-art office seen from above at an angle: seven private glass-walled offices, a meeting room, pantry, gaming and rest lounge and reception around a hallway. Drag to pan, pinch or Ctrl/Cmd + scroll to zoom (a plain scroll moves the page), and click someone to see what they are doing. Use the room buttons to focus a room. Every action is also available from the employee list and detail panel below."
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
              attention={attention}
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
          <StatusCard
            model={model}
            updatedAt={updatedAt}
            ref={card}
            onClose={() => select(null)}
          />
        ) : null}

        {/* Overlays: kept to the edges so they never cover the team */}
        <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col items-start gap-2">
            <ModeTag
              mode={state.mode}
              updatedAt={updatedAt}
              className="pointer-events-auto bg-surface/90 backdrop-blur"
            />
            {notice ? (
              <p
                data-office-notice=""
                className="pointer-events-auto max-w-full rounded-lg bg-surface/90 px-2.5 py-1 text-xs text-muted-foreground ring-1 ring-border backdrop-blur"
              >
                {notice}
              </p>
            ) : null}
            {workerOffline ? (
              <WorkerOfflineBanner className="pointer-events-auto" />
            ) : null}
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
          <div className="flex flex-wrap items-start justify-end gap-2">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="Office mode"
              value={state.mode}
              onValueChange={(value) => {
                if (value && value !== state.mode)
                  switchMode(value as OfficeMode)
              }}
              className="pointer-events-auto bg-surface/90 backdrop-blur"
            >
              <ToggleGroupItem
                value="live"
                className="data-[state=on]:text-primary"
              >
                <Radio aria-hidden="true" />
                Live
              </ToggleGroupItem>
              <ToggleGroupItem
                value="demo"
                className="data-[state=on]:text-primary"
              >
                <FlaskConical aria-hidden="true" />
                Demo
              </ToggleGroupItem>
            </ToggleGroup>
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
                {reducedMotion ? " Off by default with reduced motion." : ""}
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={state.wander}
              onChange={(e) => {
                roamTouched.current = true
                dispatch({ type: "setWander", on: e.target.checked })
              }}
              className="size-4 accent-primary"
            />
          </label>
        </section>
        <EmployeeDetails
          selectedId={selectedId}
          status={selectedStatus}
          model={model}
          movement={selectedId ? state.movement[selectedId] : null}
          mode={state.mode}
          updatedAt={updatedAt}
          announcement={
            announcement?.key === selectionKey ? announcement.text : null
          }
          moveOptions={
            selectedId && selectedStatus
              ? movementOptions(
                  selectedId,
                  selectedStatus,
                  state.movement,
                  state.mode,
                )
              : []
          }
          onMove={(option) => {
            if (selectedId) move(selectedId, option)
          }}
          onSetStatus={(status) => {
            setAnnouncement(null)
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
          <ActivityFeed
            entries={state.activity}
            mode={state.mode}
            updatedAt={updatedAt}
          />
        </div>
      </div>
    </div>
  )
}

const noSubscription = () => () => {}

/**
 * "Worker offline": the full explanation from 640 px up; below that a
 * one-line pill that expands on tap, so it never covers the office.
 */
function WorkerOfflineBanner({ className }: { className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div
      role="status"
      data-worker-offline=""
      data-expanded={open ? "" : undefined}
      className={cn("flex max-w-xs flex-col items-start gap-1", className)}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls="worker-offline-details"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-6 items-center gap-1.5 rounded-full bg-surface/95 px-2.5 text-xs font-semibold ring-1 ring-status-waiting/50 backdrop-blur sm:hidden"
      >
        <ServerOff
          aria-hidden="true"
          className="size-3.5 text-status-waiting"
        />
        Worker offline
      </button>
      <p
        id="worker-offline-details"
        className={cn(
          "items-start gap-1.5 rounded-lg bg-surface/95 px-2.5 py-1.5 text-xs ring-1 ring-status-waiting/50 backdrop-blur sm:flex",
          open ? "flex" : "hidden",
        )}
      >
        <ServerOff
          aria-hidden="true"
          className="mt-px size-3.5 shrink-0 text-status-waiting max-sm:hidden"
        />
        <span>
          <span className="font-semibold max-sm:sr-only">Worker offline.</span>{" "}
          Scout, Quill, Pixel and Vera wait in their offices. Start one with
          yarn worker:start.
        </span>
      </p>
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
