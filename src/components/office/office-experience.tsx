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
  Ellipsis,
  FlaskConical,
  LoaderCircle,
  Map as MapIcon,
  Maximize,
  Minimize,
  Radio,
  ServerOff,
  X,
} from "lucide-react"

import type { StatusDetail } from "@/components/employees/status-badge"

import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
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
  followTarget,
  loadChoices,
  panelsFor,
  saveChoices,
  type PanelChoices,
} from "@/lib/office-panels"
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

import { AboutOffice, AboutText } from "./about-office"
import { ActivityFeed } from "./activity-feed"
import { CameraControls } from "./camera-controls"
import type { CameraApi } from "./canvas/office-canvas"
import { EmployeeDetails } from "./employee-details"
import { EmployeeList } from "./employee-list"
import { OfficeMap } from "./office-map"
import {
  ActivityToggle,
  BottomSheet,
  BottomTabs,
  panelSurface,
  SidePanel,
  TeamStrip,
  useOccluderInsets,
  type SheetKind,
} from "./office-panels"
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
/** How long an idle habit (a stretch, a wave) lasts. */
export const HABIT_MS = 3000
/** How long a dropped folder stays on a desk (the renderer's DROP_SECONDS). */
const DROP_MS = 1700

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
  // The whole office (canvas and panels): the fullscreen target too.
  const root = useRef<HTMLDivElement>(null)
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null)
  const card = useRef<HTMLElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const fullscreen = useFullscreen(root)
  // A stable callback ref: an inline one would reattach (and set state) on
  // every render.
  const setRoot = useCallback((el: HTMLDivElement | null) => {
    root.current = el
    setRootEl(el)
  }, [])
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
  // Idle habits and folder drops last a moment, then end.
  useEffect(() => {
    const timers = handoffTimers.current
    for (const id of OFFICE_EMPLOYEE_IDS) {
      const h = state.habits[id]
      if (!h) continue
      const key = `habit:${id}:${h.seq}`
      if (timers.has(key)) continue
      timers.set(
        key,
        window.setTimeout(() => {
          timers.delete(key)
          dispatch({ type: "habitDone", id, seq: h.seq })
        }, HABIT_MS),
      )
    }
    for (const drop of state.drops) {
      const key = `drop:${drop.seq}`
      if (timers.has(key)) continue
      timers.set(
        key,
        window.setTimeout(() => {
          timers.delete(key)
          dispatch({ type: "dropDone", seq: drop.seq })
        }, DROP_MS),
      )
    }
  }, [state.habits, state.drops])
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

  // ── Layout: full window below the header, panels by width ───────────────
  // The office is exactly the window minus the site header's real height.
  useEffect(() => {
    const header = document.querySelector<HTMLElement>("[data-site-header]")
    if (!header) return
    const docStyle = document.documentElement.style
    const set = () =>
      docStyle.setProperty(
        "--site-header-height",
        `${header.getBoundingClientRect().height}px`,
      )
    const observer = new ResizeObserver(set)
    observer.observe(header)
    set()
    return () => {
      observer.disconnect()
      docStyle.removeProperty("--site-header-height")
    }
  }, [])

  const [width, setWidth] = useState<number | null>(null)
  useEffect(() => {
    const el = root.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.round(entry.contentRect.width)),
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // The owner's collapse / expand choices, remembered for the session.
  const [choices, setChoices] = useState<PanelChoices>(() =>
    typeof window === "undefined" ? {} : loadChoices(),
  )
  const panels = width === null ? null : panelsFor(width, choices)
  const narrow = panels?.layout === "narrow"
  // After a panel collapses or expands, focus its new toggle button.
  const focusToggle = useRef<string | null>(null)
  useEffect(() => {
    const which = focusToggle.current
    if (!which) return
    focusToggle.current = null
    document
      .querySelector<HTMLElement>(`[data-panel-toggle="${which}"]`)
      ?.focus()
  })
  const choose = (patch: PanelChoices) => {
    focusToggle.current = "team" in patch ? "team" : "activity"
    setChoices((current) => {
      const next = { ...current, ...patch }
      saveChoices(next)
      return next
    })
  }

  const [sheet, setSheet] = useState<SheetKind | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [followHandoffs, setFollowHandoffs] = useState(false)
  const [lastSeen, setLastSeen] = useState(0)
  const newestActivity = state.activity[0]?.id ?? 0
  const drawerVisible = drawerOpen && model !== null
  const activityShown = narrow
    ? sheet === "activity"
    : panels?.activity === "expanded" && !drawerVisible
  const unread = activityShown
    ? 0
    : state.activity.filter((e) => e.id > lastSeen).length

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false)
    // Focus goes back to the card's More button.
    requestAnimationFrame(() => more.current?.focus())
  }, [])
  const deselect = useCallback(() => {
    setDrawerOpen(false)
    select(null)
  }, [select])
  const pick = (id: OfficeEmployeeId | null) => {
    if (!id) return deselect()
    select(id)
    // On phones the sheet steps aside so the card (a sheet itself) shows.
    if (narrow) setSheet(null)
  }

  // Escape closes the drawer first, then a bottom sheet, then the card.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (
        target?.closest(
          "input, textarea, select, [role=dialog], [data-slot=popover-content]",
        )
      )
        return
      if (drawerVisible) closeDrawer()
      else if (sheet) setSheet(null)
      else if (selectedId) deselect()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [drawerVisible, closeDrawer, sheet, selectedId, deselect])

  const tooltipFor = (id: OfficeEmployeeId) =>
    tooltipLine(statusCardModel(state, id))
  const isLive = state.mode === "live"
  // Live: the approval inbox's pending count; Demo: who is waiting.
  const inboxCount = isLive
    ? (state.live?.inbox.pending ?? 0)
    : OFFICE_EMPLOYEE_IDS.filter((id) => state.statuses[id] === "waiting")
        .length
  // Live: who waits for the owner ("!") or an earlier step (padlock). Keyed
  // by content, so a poll that changes nothing doesn't redraw the canvas.
  const waitingKey = OFFICE_EMPLOYEE_IDS.map((id) => {
    const waits =
      isLive && state.statuses[id] === "waiting"
        ? state.live?.employees[id].waitingFor
        : null
    return waits ? `${id}=${waits}` : ""
  })
    .filter(Boolean)
    .join(",")
  const waitingFor = useMemo(
    () =>
      Object.fromEntries(
        waitingKey
          .split(",")
          .filter(Boolean)
          .map((pair) => pair.split("=")),
      ) as Partial<Record<OfficeEmployeeId, "you" | "blocked">>,
    [waitingKey],
  )
  const details = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(waitingFor).map(([id, w]) => [
          id,
          w === "you" ? "needs-you" : "blocked",
        ]),
      ) as Partial<Record<OfficeEmployeeId, StatusDetail>>,
    [waitingFor],
  )
  const workerOffline = isLive && state.live?.worker.online === false
  const updatedAt = state.live?.generatedAt ?? null
  const follow = followTarget({
    follow: followHandoffs,
    selectedId,
    handoffs: state.handoffs,
  })

  // The camera works in the free area between the panels.
  const insets = useOccluderInsets(
    root,
    [
      panels?.layout,
      panels?.team,
      panels?.activity,
      sheet,
      drawerVisible,
      display,
      (narrow || !showOffice) && selectedId,
      fullscreen.active,
      workerOffline,
      notice,
    ].join("|"),
  )

  const plan = (notice?: string) => (
    <OfficeMap
      statuses={state.statuses}
      movement={state.movement}
      selectedId={selectedId}
      onSelect={pick}
      notice={notice}
      details={details}
      insets={insets}
    />
  )

  const switches = (
    <div className="mt-3 flex flex-col gap-3 border-t border-border pt-3">
      <label className="flex items-center justify-between gap-3 text-sm">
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
          className="size-4 shrink-0 accent-primary"
        />
      </label>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>
          <span className="block font-medium">Follow handoffs</span>
          <span className="block text-xs text-muted-foreground">
            The camera glides after someone carrying work to the next office,
            then comes back. Off: the camera never moves on its own.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={followHandoffs}
          onChange={(e) => setFollowHandoffs(e.target.checked)}
          className="size-4 shrink-0 accent-primary"
        />
      </label>
    </div>
  )

  const teamList = (
    <>
      <EmployeeList
        statuses={state.statuses}
        movement={state.movement}
        selectedId={selectedId}
        onSelect={pick}
        details={details}
        hideHeading={narrow}
      />
      {switches}
    </>
  )

  const detailPanel = model ? (
    <EmployeeDetails
      selectedId={selectedId}
      status={selectedStatus}
      model={model}
      movement={selectedId ? state.movement[selectedId] : null}
      mode={state.mode}
      updatedAt={updatedAt}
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
      onClose={closeDrawer}
    />
  ) : null

  const feed = (
    <ActivityFeed
      entries={state.activity}
      mode={state.mode}
      updatedAt={updatedAt}
      bare
    />
  )

  const modeToggle = (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Office mode"
      value={state.mode}
      onValueChange={(value) => {
        if (value && value !== state.mode) switchMode(value as OfficeMode)
      }}
      className="pointer-events-auto bg-surface/90 backdrop-blur"
    >
      <ToggleGroupItem value="live" className="data-[state=on]:text-primary">
        <Radio aria-hidden="true" />
        Live
      </ToggleGroupItem>
      <ToggleGroupItem value="demo" className="data-[state=on]:text-primary">
        <FlaskConical aria-hidden="true" />
        Demo
      </ToggleGroupItem>
    </ToggleGroup>
  )

  const fullscreenButton = (style: "icon" | "with-label") =>
    fullscreen.supported ? (
      <Button
        variant="outline"
        size={style === "icon" ? "icon-sm" : "sm"}
        aria-label={fullscreen.active ? "Exit fullscreen" : "Enter fullscreen"}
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
        {style === "with-label"
          ? fullscreen.active
            ? "Exit fullscreen"
            : "Fullscreen"
          : null}
      </Button>
    ) : null

  const displayToggle = (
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
        aria-label="Office"
        className="data-[state=on]:text-primary"
      >
        <Building2 aria-hidden="true" />
        <span className="max-md:sr-only">Office</span>
      </ToggleGroupItem>
      <ToggleGroupItem
        value="plan"
        aria-label="Floor plan"
        className="data-[state=on]:text-primary"
      >
        <MapIcon aria-hidden="true" />
        <span className="max-md:sr-only">Floor plan</span>
      </ToggleGroupItem>
    </ToggleGroup>
  )

  // The live region: selection, status, mode switches and live changes.
  const selectedLine =
    selectedId && selectedStatus
      ? `${getOfficeEmployee(selectedId).name}: ${statusMeta[selectedStatus].label} (${isLive ? "live" : "simulated"} status). ${model?.location ?? ""}`
      : ""

  return (
    <div
      ref={setRoot}
      role="region"
      aria-label="Office view"
      aria-describedby="office-view-help"
      data-fullscreen={fullscreen.active ? "" : undefined}
      data-layout={panels?.layout}
      className={cn(
        "relative w-full overflow-hidden bg-[radial-gradient(ellipse_at_top,var(--surface-raised),var(--background)_75%)]",
        fullscreen.active
          ? "h-dvh"
          : "h-[calc(100dvh-var(--site-header-height))]",
      )}
    >
      <p id="office-view-help" className="sr-only">
        {showOffice
          ? "Pixel-art office seen from above at an angle: seven private glass-walled offices, a meeting room, pantry, gaming and rest lounge and reception around a hallway. Drag to pan, scroll or pinch to zoom, and click someone to see what they are doing. Use the room buttons to focus a room. Every action is also available from the Team panel and the status card's More drawer."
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

      {/*
        One grid over the canvas. DOM order is the tab order: top bar → Team →
        office → bottom bar → Activity or details; grid areas place them.
      */}
      <div className="pointer-events-none absolute inset-0 grid grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 p-3 [grid-template-areas:'top_top_top'_'team_._side'_'bottom_bottom_bottom']">
        {/* ── Top bar (one row on phones; the rest sits in the "⋯" menu) ── */}
        <div
          data-occluder="top"
          data-top-bar=""
          className={cn(
            "relative z-20 flex items-start justify-between gap-2 [grid-area:top]",
            narrow ? "flex-nowrap" : "flex-wrap",
          )}
        >
          <div className="flex min-w-0 flex-col items-start gap-1.5">
            <div
              className={cn(
                "flex min-w-0 items-start gap-1.5",
                narrow ? "flex-row" : "flex-col",
              )}
            >
              <ModeTag
                mode={state.mode}
                updatedAt={updatedAt}
                compact={narrow}
                className="pointer-events-auto shrink-0 bg-surface/90 backdrop-blur"
              />
              {workerOffline ? (
                <WorkerOfflineBanner className="pointer-events-auto" />
              ) : null}
            </div>
            {notice ? (
              <p
                data-office-notice=""
                className="pointer-events-auto max-w-full rounded-lg bg-surface/90 px-2.5 py-1 text-xs text-muted-foreground ring-1 ring-border backdrop-blur"
              >
                {notice}
              </p>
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
          {narrow ? (
            <div className="flex shrink-0 items-start gap-2">
              {showOffice ? (
                <CameraControls
                  camera={camera}
                  className="pointer-events-auto"
                />
              ) : null}
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="Office menu"
                    className="pointer-events-auto bg-surface/90 backdrop-blur"
                  >
                    <Ellipsis aria-hidden="true" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  container={fullscreen.active ? rootEl : null}
                  aria-label="Office menu"
                  className="flex w-72 flex-col gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <p className="text-xs font-medium text-muted-foreground">
                      Mode
                    </p>
                    {modeToggle}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <p className="text-xs font-medium text-muted-foreground">
                      View
                    </p>
                    {displayToggle}
                  </div>
                  {fullscreenButton("with-label")}
                  <details className="text-sm">
                    <summary className="cursor-pointer font-medium">
                      About this office
                    </summary>
                    <div className="mt-2">
                      <AboutText />
                    </div>
                  </details>
                </PopoverContent>
              </Popover>
            </div>
          ) : (
            <div className="flex flex-wrap items-start justify-end gap-2">
              {modeToggle}
              {displayToggle}
              <AboutOffice
                container={fullscreen.active ? rootEl : null}
                className="pointer-events-auto bg-surface/90 backdrop-blur"
              />
              {fullscreenButton("icon")}
            </div>
          )}
        </div>

        {/* ── Team (left) ── */}
        {panels && !narrow ? (
          <div className="relative z-10 flex min-h-0 items-start [grid-area:team]">
            {panels.team === "expanded" ? (
              <SidePanel
                label="Team"
                side="left"
                onCollapse={() => choose({ team: false })}
              >
                {teamList}
              </SidePanel>
            ) : (
              <TeamStrip
                statuses={state.statuses}
                selectedId={selectedId}
                onSelect={pick}
                onExpand={() => choose({ team: true })}
              />
            )}
          </div>
        ) : null}

        {/* ── The office itself: canvas or floor plan, and the card ── */}
        <div className="pointer-events-auto absolute inset-0 z-0">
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
                waitingFor={waitingFor}
                habits={state.habits}
                drops={state.drops}
                follow={follow}
                insets={insets}
                live={live}
                cameraRef={camera}
                onSelect={pick}
                onArrive={onArrive}
                tooltipFor={tooltipFor}
                cardRef={card}
              />
            </SceneErrorBoundary>
          ) : (
            plan()
          )}
          {/* The drawer stands in for the card (the selection ring stays). */}
          {model &&
          !drawerVisible &&
          !(narrow && sheet) &&
          (showOffice || narrow) ? (
            <StatusCard
              model={model}
              updatedAt={updatedAt}
              ref={card}
              onClose={deselect}
              detailsOpen={drawerVisible}
              onMore={() =>
                drawerVisible ? closeDrawer() : setDrawerOpen(true)
              }
              moreRef={more}
              occludes={narrow}
              compact={panels?.layout === "medium"}
            />
          ) : null}
        </div>

        {/* ── Bottom bar ── */}
        <div
          data-occluder="bottom"
          className={cn(
            "relative z-10 [grid-area:bottom]",
            narrow ? "flex justify-center" : "flex items-end gap-2",
          )}
        >
          {narrow ? (
            <BottomTabs
              open={sheet}
              onOpen={(next) => {
                if (sheet === "activity" || next === "activity")
                  setLastSeen(newestActivity)
                setSheet(next)
              }}
              unread={unread}
            />
          ) : showOffice ? (
            <>
              <CameraControls
                camera={camera}
                className="pointer-events-auto shrink-0"
              />
              {/* Centred in the space left; scrolls sideways when it doesn't fit. */}
              <div className="flex min-w-0 flex-1 justify-center">
                <RoomSwitcher
                  view={state.view}
                  onChange={setView}
                  className="pointer-events-auto"
                />
              </div>
            </>
          ) : null}
        </div>

        {/* ── Activity or details (right) ── */}
        {panels && !narrow ? (
          <div className="relative z-10 flex min-h-0 flex-col items-end [grid-area:side]">
            {drawerVisible ? (
              <SidePanel
                id="office-details"
                label="Details"
                side="right"
                className="w-[22rem]"
              >
                {detailPanel}
              </SidePanel>
            ) : model && !showOffice ? (
              // Floor plan: no character to stand beside, so the card sits
              // in the side column (in place of Activity, like the drawer).
              <StatusCard
                model={model}
                updatedAt={updatedAt}
                ref={card}
                onClose={deselect}
                onMore={() => setDrawerOpen(true)}
                moreRef={more}
                docked
              />
            ) : panels.activity === "expanded" ? (
              <SidePanel
                label="Activity"
                side="right"
                onCollapse={() => {
                  setLastSeen(newestActivity)
                  choose({ activity: false })
                }}
              >
                {feed}
              </SidePanel>
            ) : (
              <ActivityToggle
                unread={unread}
                onExpand={() => choose({ activity: true })}
              />
            )}
          </div>
        ) : null}

        {/* ── Phones: bottom sheets ── */}
        {narrow && drawerVisible ? (
          <BottomSheet
            id="office-details"
            label="Details"
            onClose={closeDrawer}
          >
            {detailPanel}
          </BottomSheet>
        ) : narrow && sheet === "team" ? (
          <BottomSheet
            id="office-sheet-team"
            label="Team"
            onClose={() => setSheet(null)}
          >
            {teamList}
          </BottomSheet>
        ) : narrow && sheet === "activity" ? (
          <BottomSheet
            id="office-sheet-activity"
            label="Activity"
            onClose={() => setSheet(null)}
          >
            {feed}
          </BottomSheet>
        ) : narrow && sheet === "rooms" ? (
          <BottomSheet
            id="office-sheet-rooms"
            label="Rooms"
            onClose={() => setSheet(null)}
          >
            <RoomSwitcher
              view={state.view}
              onChange={(view) => {
                setView(view)
                setSheet(null)
              }}
              className="flex-wrap shadow-none"
            />
          </BottomSheet>
        ) : null}
      </div>

      {fullscreen.error ? (
        <div
          role="status"
          className={cn(
            "absolute inset-x-3 top-16 z-30 mx-auto flex max-w-md items-start gap-2 rounded-lg p-3 text-sm",
            panelSurface,
          )}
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

      {/* One polite announcement: selection, status, mode and live changes. */}
      <p aria-live="polite" className="sr-only">
        {announcement?.key === selectionKey ? announcement.text : selectedLine}
      </p>
    </div>
  )
}

const noSubscription = () => () => {}

/**
 * "Worker offline": a one-line pill under the top bar that expands on tap or
 * click, so it never covers the office (DV-002C Phase 3: at every width).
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
        className="inline-flex h-6 items-center gap-1.5 rounded-full bg-surface/95 px-2.5 text-xs font-semibold ring-1 ring-status-waiting/50 backdrop-blur"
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
          "items-start gap-1.5 rounded-lg bg-surface/95 px-2.5 py-1.5 text-xs ring-1 ring-status-waiting/50 backdrop-blur",
          open ? "flex" : "hidden",
        )}
      >
        <span>
          <span className="sr-only">Worker offline.</span> Scout, Quill, Pixel
          and Vera wait in their offices. Start one with yarn worker:start.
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
