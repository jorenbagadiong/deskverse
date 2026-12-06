/**
 * The office's state machine: statuses, movement, activity and free roam.
 *
 * Demo mode: statuses are SIMULATED (`setStatus` from the simulated actions);
 * no agent runs, nothing is sent anywhere.
 * Live mode (DV-002C Phase 2): statuses come from the local database through
 * `liveUpdate` (GET /api/office/state); simulated actions are ignored. The
 * same rules (claimed spots, capacities, busy reasons, BREAK_TICKS) apply in
 * both modes, plus handoff walks and waiting for the owner at the inbox.
 */
import { statusMeta, type EmployeeStatus } from "@/config/employee-status"
import {
  getOfficeEmployee,
  officeEmployees,
  type OfficeEmployeeId,
  type RoomId,
  type ViewMode,
} from "@/config/office"

import {
  handoffsBetween,
  NEXT_STOP,
  STAGE_EMPLOYEES,
  type LiveEmployee,
  type OfficeLiveState,
} from "./office-live-state"
import {
  activityOf,
  arrivalMessage,
  claimedNode,
  freeSpot,
  isAtDesk,
  isHeadingTo,
  roomOf,
  startOf,
  type Activity,
  type LiveLocation,
  type Movement,
} from "./office-movement"
import {
  DESTINATION_LABEL,
  deskNode,
  doorNode,
  getNode,
  HANDOFF_STOPS,
  handoffStop,
  INBOX_SPOTS,
  planRoute,
  spotsFor,
  type DestinationKind,
} from "./office-navigation"
import {
  chooseRoamReason,
  nextRandom,
  RETURN_CHANCE,
  ROAM_DESTINATIONS,
  ROAM_REASONS,
} from "./office-roam"

export type SimulatedAction = {
  id: string
  label: string
  next: EmployeeStatus
  /** Visual weight of the button. */
  intent: "primary" | "secondary" | "danger"
}

/** Contextual actions available from each state. */
export const simulatedActions: Record<EmployeeStatus, SimulatedAction[]> = {
  idle: [
    {
      id: "assign",
      label: "Assign sample task",
      next: "working",
      intent: "primary",
    },
  ],
  working: [
    {
      id: "request-approval",
      label: "Request approval",
      next: "waiting",
      intent: "primary",
    },
    {
      id: "finish",
      label: "Finish task",
      next: "completed",
      intent: "secondary",
    },
    { id: "fail", label: "Simulate failure", next: "failed", intent: "danger" },
  ],
  waiting: [
    { id: "approve", label: "Approve", next: "completed", intent: "primary" },
    {
      id: "request-changes",
      label: "Request changes",
      next: "working",
      intent: "secondary",
    },
  ],
  completed: [
    {
      id: "new-task",
      label: "Start new task",
      next: "working",
      intent: "primary",
    },
    { id: "rest", label: "Return to idle", next: "idle", intent: "secondary" },
  ],
  failed: [
    { id: "retry", label: "Retry", next: "working", intent: "primary" },
    { id: "dismiss", label: "Dismiss", next: "idle", intent: "secondary" },
  ],
}

export type ActivityEntry = {
  /** Monotonic sequence number; also used as a stable React key. */
  id: number
  employeeId: OfficeEmployeeId
  /** Task status at the time of the entry. */
  status: EmployeeStatus
  /** Status changes and movement events are logged separately. */
  kind: "status" | "movement"
  /** Body activity, for movement entries. */
  activity?: Activity
  message: string
}

export type OfficeMode = "demo" | "live"

/**
 * A handoff walk (Live mode): celebrate at the desk, carry the folder to the
 * next office's door (or the reception desk), wait there briefly, walk back.
 */
export type Handoff = {
  /** Sequence number: timers for an old handoff are ignored. */
  id: number
  phase: "celebrating" | "out" | "at-door"
  /** The node the work is carried to. */
  stop: string
}

/**
 * A short idle habit (DV-002C Phase 3), shown for a few seconds: a stretch
 * at the desk, or a wave between a visitor and their host.
 */
export type Habit = { seq: number; kind: "stretch" | "wave" }

/**
 * Finished work handed over without a walk (the sender was busy): a small
 * folder lands on the receiver's desk (or the reception desk).
 */
export type FolderDrop = {
  seq: number
  from: OfficeEmployeeId
  to: OfficeEmployeeId | "inbox"
}

/** Live positions of walkers, read from the canvas when an action is dispatched. */
export type LiveLocations = Partial<Record<OfficeEmployeeId, LiveLocation>>

export type OfficeState = {
  /** Demo (simulated statuses) or Live (statuses from the database). */
  mode: OfficeMode
  /** The latest Live response (null in Demo, or before the first one). */
  live: OfficeLiveState | null
  handoffs: Partial<Record<OfficeEmployeeId, Handoff>>
  nextHandoffId: number
  habits: Partial<Record<OfficeEmployeeId, Habit>>
  drops: FolderDrop[]
  /** Sequence numbers for habits and folder drops. */
  nextSeq: number
  selectedId: OfficeEmployeeId | null
  /** Camera view: the whole office or one room. */
  view: ViewMode
  statuses: Record<OfficeEmployeeId, EmployeeStatus>
  /** Physical movement, independent of task status. */
  movement: Record<OfficeEmployeeId, Movement>
  activity: ActivityEntry[]
  /** The last few entries per employee (status card "Recent"). */
  recent: Record<OfficeEmployeeId, ActivityEntry[]>
  nextActivityId: number
  nextRouteId: number
  /** Free roam: idle employees get up and wander with a purpose. */
  wander: boolean
  tick: number
  wanderCursor: number
  /** Seeded random source for free roam (deterministic). */
  seed: number
}

export type OfficeAction =
  /** `room`: where the employee is right now (the scene's live reading). */
  | { type: "select"; id: OfficeEmployeeId | null; room?: RoomId | null }
  | { type: "setView"; view: ViewMode; selectedRoom?: RoomId | null }
  | {
      type: "setStatus"
      id: OfficeEmployeeId
      status: EmployeeStatus
      /** Live position, needed only if the employee is walking. */
      from?: LiveLocation
      instant?: boolean
    }
  | {
      type: "goTo"
      id: OfficeEmployeeId
      destination: DestinationKind
      from?: LiveLocation
      /** Reduced motion: arrive immediately instead of walking. */
      instant?: boolean
    }
  | { type: "stop"; id: OfficeEmployeeId; at: LiveLocation }
  | { type: "arrive"; id: OfficeEmployeeId; routeId: number }
  | { type: "setWander"; on: boolean }
  | { type: "ambientTick"; instant?: boolean }
  | {
      type: "setMode"
      mode: OfficeMode
      from?: LiveLocations
      instant?: boolean
    }
  | {
      type: "liveUpdate"
      state: OfficeLiveState
      from?: LiveLocations
      /** Reduced motion: positions snap and handoff walks are skipped. */
      instant?: boolean
    }
  | {
      type: "handoffDepart"
      id: OfficeEmployeeId
      handoff: number
      from?: LiveLocation
    }
  | {
      type: "handoffReturn"
      id: OfficeEmployeeId
      handoff: number
      from?: LiveLocation
    }
  | { type: "habitDone"; id: OfficeEmployeeId; seq: number }
  | { type: "dropDone"; seq: number }

export const MAX_ACTIVITY = 4
/** Recent entries kept per employee for the status card. */
export const MAX_RECENT = 4
/** Ambient ticks an employee stays at a roam stop before moving on. */
export const BREAK_TICKS = 3
/** Chance per free-roam tick that an idle colleague at their desk stretches. */
export const STRETCH_CHANCE = 0.35
/** Folder drops kept at once (older ones have landed already). */
export const MAX_DROPS = 4

/** Demo mode's simulated starting statuses. */
const demoStatuses = () =>
  Object.fromEntries(
    officeEmployees.map((e) => [e.id, e.initialStatus]),
  ) as Record<OfficeEmployeeId, EmployeeStatus>

/** Live mode starts with everyone idle until the first response arrives. */
const idleStatuses = () =>
  Object.fromEntries(officeEmployees.map((e) => [e.id, "idle"])) as Record<
    OfficeEmployeeId,
    EmployeeStatus
  >

export function createInitialOfficeState(
  options: { wander?: boolean; seed?: number; mode?: OfficeMode } = {},
): OfficeState {
  const mode = options.mode ?? "demo"
  return {
    mode,
    live: null,
    handoffs: {},
    nextHandoffId: 1,
    habits: {},
    drops: [],
    nextSeq: 1,
    selectedId: null,
    view: "office",
    statuses: mode === "live" ? idleStatuses() : demoStatuses(),
    movement: Object.fromEntries(
      officeEmployees.map((e) => [
        e.id,
        { kind: "at", node: deskNode(e.id), since: 0 },
      ]),
    ) as Record<OfficeEmployeeId, Movement>,
    activity: [],
    recent: Object.fromEntries(
      officeEmployees.map((e) => [e.id, [] as ActivityEntry[]]),
    ) as Record<OfficeEmployeeId, ActivityEntry[]>,
    nextActivityId: 1,
    nextRouteId: 1,
    wander: options.wander ?? false,
    tick: 0,
    wanderCursor: 0,
    seed: options.seed ?? 20261204,
  }
}

export function statusMessage(id: OfficeEmployeeId, status: EmployeeStatus) {
  const employee = getOfficeEmployee(id)
  return `${employee.name} is now ${statusMeta[status].label.toLowerCase()}: ${employee.tasks[status]}`
}

function log(
  state: OfficeState,
  entry: Omit<ActivityEntry, "id" | "status"> & { status?: EmployeeStatus },
): OfficeState {
  const full: ActivityEntry = {
    ...entry,
    id: state.nextActivityId,
    status: entry.status ?? state.statuses[entry.employeeId],
  }
  return {
    ...state,
    activity: [full, ...state.activity].slice(0, MAX_ACTIVITY),
    recent: {
      ...state.recent,
      [entry.employeeId]: [full, ...state.recent[entry.employeeId]].slice(
        0,
        MAX_RECENT,
      ),
    },
    nextActivityId: state.nextActivityId + 1,
  }
}

const titleCase = (id: string) => `${id[0].toUpperCase()}${id.slice(1)}`

function walkMessage(
  name: string,
  destination: DestinationKind,
  target: string,
) {
  if (destination === "visit")
    return `${name} is walking over to ${titleCase(target.slice("visit:".length))}'s office for a chat.`
  if (destination === "desk")
    return `${name} is walking back to their workstation.`
  return `${name} is walking to the ${DESTINATION_LABEL[destination]}.`
}

/** Sends an employee towards a desk, spot or seat (or straight there when instant). */
function moveTo(
  state: OfficeState,
  id: OfficeEmployeeId,
  destination: DestinationKind,
  from?: LiveLocation,
  instant = false,
  /** A specific free spot to prefer (free roam picks which colleague to visit). */
  prefer?: string,
): OfficeState {
  const free = freeSpot(destination, id, state.movement)
  const target = prefer && free && isFree(state, id, prefer) ? prefer : free
  if (!target) return state
  return walkTo(state, id, destination, target, from, instant)
}

/** Sends an employee to one exact node (or puts them there when instant). */
function walkTo(
  state: OfficeState,
  id: OfficeEmployeeId,
  destination: DestinationKind,
  target: string,
  from?: LiveLocation,
  instant = false,
): OfficeState {
  const current = state.movement[id]
  if (current.kind === "at" && current.node === target) return state
  if (current.kind === "walking" && current.target === target) return state
  const name = getOfficeEmployee(id).name
  // Getting up ends any habit (a stretch, a wave).
  state = dropHabit(state, id)

  if (instant) {
    const next = {
      ...state,
      movement: {
        ...state.movement,
        [id]: { kind: "at", node: target, since: state.tick } as Movement,
      },
    }
    return log(next, {
      employeeId: id,
      kind: "movement",
      activity: activityOf(next.movement[id]),
      message: arrivalMessage(name, target),
    })
  }

  const route = planRoute(startOf(current, from), target)
  if (!route) return state
  const walking: Movement = {
    kind: "walking",
    routeId: state.nextRouteId,
    route,
    destination,
    target,
  }
  const next = {
    ...state,
    movement: { ...state.movement, [id]: walking },
    nextRouteId: state.nextRouteId + 1,
  }
  return log(next, {
    employeeId: id,
    kind: "movement",
    activity: "walking",
    message: walkMessage(name, destination, target),
  })
}

/** Whether a spot is unclaimed by anyone else. */
function isFree(state: OfficeState, id: OfficeEmployeeId, spot: string) {
  return Object.entries(state.movement).every(([other, m]) => {
    if (other === id) return true
    const claimed =
      m.kind === "at" ? m.node : m.kind === "walking" ? m.target : null
    return claimed !== spot
  })
}

/** Roam destinations that still have a free spot for this employee. */
function roamOptions(state: OfficeState, id: OfficeEmployeeId) {
  return new Set(
    ROAM_REASONS.map((r) => r.destination).filter(
      (d) => freeSpot(d, id, state.movement) !== null,
    ),
  )
}

/**
 * Who may roam: never working (at desk means busy) or waiting (hand up).
 * Live mode is stricter: only idle colleagues with nowhere to be, not in
 * the middle of a handoff, and not the pipeline while the worker is offline
 * (decision 3: they idle in their offices).
 */
function mayRoam(state: OfficeState, id: OfficeEmployeeId) {
  const status = state.statuses[id]
  if (state.mode === "demo") return status === "idle" || status === "completed"
  if (status !== "idle" || state.handoffs[id] || !state.live) return false
  if (state.live.employees[id].destination !== "desk") return false
  return (
    state.live.worker.online ||
    !(STAGE_EMPLOYEES as OfficeEmployeeId[]).includes(id)
  )
}

/** Logs a status change and applies the one movement rule tied to it. */
function applyStatus(
  state: OfficeState,
  id: OfficeEmployeeId,
  status: EmployeeStatus,
  message: string | null,
  from?: LiveLocation,
  instant?: boolean,
): OfficeState {
  const changed = {
    ...dropHabit(state, id),
    statuses: { ...state.statuses, [id]: status },
  }
  let next = message
    ? log(changed, { employeeId: id, kind: "status", status, message })
    : changed
  // A working task needs the workstation: walk back first (status is kept).
  const m = next.movement[id]
  if (status === "working" && !isAtDesk(m, id) && !isHeadingTo(m, "desk")) {
    next = dropHandoff(next, id)
    next = moveTo(next, id, "desk", from, instant)
  }
  return next
}

function dropHabit(state: OfficeState, id: OfficeEmployeeId): OfficeState {
  if (!state.habits[id]) return state
  const habits = { ...state.habits }
  delete habits[id]
  return { ...state, habits }
}

function startHabit(
  state: OfficeState,
  id: OfficeEmployeeId,
  kind: Habit["kind"],
): OfficeState {
  return {
    ...state,
    habits: { ...state.habits, [id]: { seq: state.nextSeq, kind } },
    nextSeq: state.nextSeq + 1,
  }
}

/**
 * One seeded roll per free-roam tick: maybe one idle colleague at their desk
 * (not already doing something) stretches.
 */
function maybeStretch(state: OfficeState): OfficeState {
  const candidates = officeEmployees.filter(
    (e) =>
      mayRoam(state, e.id) &&
      isAtDesk(state.movement[e.id], e.id) &&
      !state.habits[e.id],
  )
  if (candidates.length === 0) return state
  const { value, seed } = nextRandom(state.seed)
  const next = { ...state, seed }
  if (value >= STRETCH_CHANCE) return next
  const pick =
    candidates[Math.floor((value / STRETCH_CHANCE) * candidates.length)]
  return startHabit(next, pick.id, "stretch")
}

function dropHandoff(state: OfficeState, id: OfficeEmployeeId): OfficeState {
  if (!state.handoffs[id]) return state
  const handoffs = { ...state.handoffs }
  delete handoffs[id]
  return { ...state, handoffs }
}

/** Waiting for the owner: an inbox spot or their own door. */
const isWaitingSpot = (node: string | null, id: OfficeEmployeeId) =>
  node !== null &&
  ((INBOX_SPOTS as readonly string[]).includes(node) || node === doorNode(id))

/** Somewhere only Live mode sends people (waiting spots, handoff stops). */
const isLiveOnlySpot = (node: string | null, id: OfficeEmployeeId) =>
  node !== null && (isWaitingSpot(node, id) || HANDOFF_STOPS.includes(node))

export function liveStatusMessage(id: OfficeEmployeeId, entry: LiveEmployee) {
  const employee = getOfficeEmployee(id)
  return `${employee.name} is now ${statusMeta[entry.status].label.toLowerCase()}: ${entry.rightNow}`
}

/**
 * Decision 2: someone who needs the owner waits at the reception inbox (two
 * spots), else at their own door; once it's resolved they walk back. People
 * whose status keeps them at the desk (working, failed, blocked) head back
 * to it. The worker being offline is not such a status: it only stops
 * automatic free roam (mayRoam), so a break the owner sends Scout, Quill,
 * Pixel or Vera on runs its normal course instead of being undone on every
 * live update.
 */
function placeLive(
  state: OfficeState,
  id: OfficeEmployeeId,
  entry: LiveEmployee,
  from?: LiveLocation,
  instant?: boolean,
): OfficeState {
  const m = state.movement[id]
  const claimed = claimedNode(m)
  const atInbox =
    claimed !== null && (INBOX_SPOTS as readonly string[]).includes(claimed)
  const atDoor = claimed === doorNode(id)
  if (entry.destination === "inbox") {
    if (atInbox) return state
    const next = dropHandoff(state, id)
    if (freeSpot("inbox", id, next.movement))
      return moveTo(next, id, "inbox", from, instant)
    return atDoor ? next : moveTo(next, id, "door", from, instant)
  }
  if (entry.destination === "door")
    return atDoor
      ? state
      : moveTo(dropHandoff(state, id), id, "door", from, instant)
  if (atInbox || atDoor) return moveTo(state, id, "desk", from, instant)
  const stays =
    entry.status === "working" ||
    entry.status === "failed" ||
    entry.status === "waiting"
  if (stays && !isAtDesk(m, id) && !isHeadingTo(m, "desk")) {
    return moveTo(dropHandoff(state, id), id, "desk", from, instant)
  }
  return state
}

/** Finished work is carried to the next office in pipeline order. */
function startHandoff(
  state: OfficeState,
  id: OfficeEmployeeId,
  entry: LiveEmployee,
  instant?: boolean,
): OfficeState {
  const to = NEXT_STOP[id]
  if (!to) return state
  const name = getOfficeEmployee(id).name
  const toName =
    to === "inbox" ? "the reception inbox" : getOfficeEmployee(to).name
  const what =
    to === "inbox" ? "a video" : (entry.ticket?.reference ?? "new work")
  // Working colleagues can't leave their desk; under reduced motion there
  // are no walks. The handoff is still recorded.
  const stays =
    instant ||
    entry.status === "working" ||
    entry.status === "failed" ||
    entry.destination !== "desk" ||
    !!state.handoffs[id]
  if (stays) {
    // Too busy to walk (not reduced motion): the folder lands on the
    // receiver's desk instead. Walks are never queued.
    const dropped: OfficeState = instant
      ? state
      : {
          ...state,
          drops: [...state.drops, { seq: state.nextSeq, from: id, to }].slice(
            -MAX_DROPS,
          ),
          nextSeq: state.nextSeq + 1,
        }
    return log(dropped, {
      employeeId: id,
      kind: "status",
      message: `${name} handed ${what} over to ${toName}.`,
    })
  }
  return log(
    {
      ...state,
      handoffs: {
        ...state.handoffs,
        [id]: {
          id: state.nextHandoffId,
          phase: "celebrating",
          stop: handoffStop(to),
        },
      },
      nextHandoffId: state.nextHandoffId + 1,
    },
    {
      employeeId: id,
      kind: "status",
      message: `${name} finished ${what} and is taking it to ${toName}.`,
    },
  )
}

/** Sends someone on a roam: a weighted reason, then a free spot for it. */
function roam(
  state: OfficeState,
  id: OfficeEmployeeId,
  instant: boolean | undefined,
  exclude?: DestinationKind,
): OfficeState {
  let { value, seed } = nextRandom(state.seed)
  const choice = chooseRoamReason(value, roamOptions(state, id), exclude)
  let next: OfficeState = { ...state, seed }
  if (!choice) return next
  // Which colleague to visit (or which spot) is part of the same roll.
  let prefer: string | undefined
  if (choice.destination === "visit") {
    ;({ value, seed } = nextRandom(seed))
    const free = spotsFor("visit", id).filter((s) => isFree(next, id, s))
    prefer = free[Math.floor(value * free.length)]
    next = { ...next, seed }
  }
  return moveTo(next, id, choice.destination, undefined, instant, prefer)
}

const currentRoom = (
  state: OfficeState,
  id: OfficeEmployeeId,
  live?: RoomId | null,
) => (live === undefined ? roomOf(state.movement[id]) : live)

export function officeReducer(
  state: OfficeState,
  action: OfficeAction,
): OfficeState {
  switch (action.type) {
    case "select": {
      if (action.id === null) {
        return state.selectedId === null
          ? state
          : { ...state, selectedId: null }
      }
      // A room view only frames that room: show the whole office when the
      // employee is somewhere else. The camera then focuses them either way.
      const room = currentRoom(state, action.id, action.room)
      const view =
        state.view === "office" || state.view === room ? state.view : "office"
      if (state.selectedId === action.id && state.view === view) return state
      return { ...state, selectedId: action.id, view }
    }
    case "setView": {
      if (state.view === action.view) return state
      // Keep the selection only if they are in the room being framed.
      const room = state.selectedId
        ? currentRoom(state, state.selectedId, action.selectedRoom)
        : null
      const keep = action.view === "office" || room === action.view
      return {
        ...state,
        view: action.view,
        selectedId: keep ? state.selectedId : null,
      }
    }
    case "setStatus": {
      // Live statuses come from the database; simulated actions are Demo only.
      if (state.mode === "live") return state
      if (state.statuses[action.id] === action.status) return state
      return applyStatus(
        state,
        action.id,
        action.status,
        statusMessage(action.id, action.status),
        action.from,
        action.instant,
      )
    }
    case "goTo": {
      const status = state.statuses[action.id]
      // Working employees don't leave for breaks (they may always return to the desk).
      if (action.destination !== "desk" && status === "working") return state
      // Live: only idle colleagues take breaks (their statuses are real).
      if (
        state.mode === "live" &&
        action.destination !== "desk" &&
        status !== "idle"
      )
        return state
      return moveTo(
        state,
        action.id,
        action.destination,
        action.from,
        action.instant,
      )
    }
    case "stop": {
      const m = state.movement[action.id]
      if (m.kind !== "walking") return state
      const stopped: Movement = action.at.node
        ? { kind: "at", node: action.at.node, since: state.tick }
        : action.at.edge
          ? { kind: "stopped", point: action.at.point, edge: action.at.edge }
          : m
      if (stopped === m) return state
      return log(
        {
          ...dropHandoff(state, action.id),
          movement: { ...state.movement, [action.id]: stopped },
        },
        {
          employeeId: action.id,
          kind: "movement",
          activity: activityOf(stopped),
          message: `${getOfficeEmployee(action.id).name} stopped walking.`,
        },
      )
    }
    case "arrive": {
      const m = state.movement[action.id]
      if (m.kind !== "walking" || m.routeId !== action.routeId) return state
      const arrived: Movement = {
        kind: "at",
        node: m.target,
        since: state.tick,
      }
      let next: OfficeState = {
        ...state,
        movement: { ...state.movement, [action.id]: arrived },
      }
      // A handoff walk reached the next office: wait there, then go back.
      const h = next.handoffs[action.id]
      if (h?.phase === "out")
        next =
          h.stop === m.target
            ? {
                ...next,
                handoffs: {
                  ...next.handoffs,
                  [action.id]: { ...h, phase: "at-door" },
                },
              }
            : dropHandoff(next, action.id)
      // Dropping by a colleague's office: a wave between visitor and host
      // (the host only if they're idle at their desk).
      if (getNode(m.target).spot === "visit") {
        next = startHabit(next, action.id, "wave")
        const host = m.target.slice("visit:".length) as OfficeEmployeeId
        if (
          next.statuses[host] === "idle" &&
          isAtDesk(next.movement[host], host)
        )
          next = startHabit(next, host, "wave")
      }
      return log(next, {
        employeeId: action.id,
        kind: "movement",
        activity: activityOf(arrived),
        message: arrivalMessage(getOfficeEmployee(action.id).name, m.target),
      })
    }
    case "setWander":
      return state.wander === action.on
        ? state
        : { ...state, wander: action.on }
    case "ambientTick": {
      if (!state.wander) return state
      const tick = state.tick + 1
      let next: OfficeState = maybeStretch({ ...state, tick })
      // 1. Someone who has stayed at a roam stop long enough moves on: back
      //    to their office, or on to another reason to be up.
      const done = officeEmployees.find((e) => {
        const m = next.movement[e.id]
        const spot = m.kind === "at" ? getNode(m.node).spot : undefined
        return (
          m.kind === "at" &&
          spot !== undefined &&
          ROAM_DESTINATIONS.has(spot) &&
          tick - m.since >= BREAK_TICKS
        )
      })
      if (done) {
        const { value, seed } = nextRandom(next.seed)
        next = { ...next, seed }
        const m = next.movement[done.id]
        const here = m.kind === "at" ? getNode(m.node).spot : undefined
        if (value < RETURN_CHANCE || !mayRoam(next, done.id))
          return moveTo(next, done.id, "desk", undefined, action.instant)
        const roamed = roam(next, done.id, action.instant, here)
        return roamed.movement[done.id] === m
          ? moveTo(roamed, done.id, "desk", undefined, action.instant)
          : roamed
      }
      // 2. Otherwise the next idle (or finished) employee at their desk gets up.
      for (let i = 0; i < officeEmployees.length; i++) {
        const index = (state.wanderCursor + i) % officeEmployees.length
        const e = officeEmployees[index]
        if (mayRoam(next, e.id) && isAtDesk(next.movement[e.id], e.id)) {
          next = { ...next, wanderCursor: index + 1 }
          return roam(next, e.id, action.instant)
        }
      }
      return next
    }
    case "setMode": {
      if (state.mode === action.mode) return state
      let next: OfficeState = {
        ...state,
        mode: action.mode,
        live: null,
        handoffs: {},
        habits: {},
        drops: [],
        statuses: action.mode === "demo" ? demoStatuses() : idleStatuses(),
      }
      // Leave Live-only spots; anyone whose new status needs the desk goes back.
      for (const { id } of officeEmployees) {
        const m = next.movement[id]
        const status = next.statuses[id]
        if (
          isLiveOnlySpot(claimedNode(m), id) ||
          (status !== "idle" &&
            status !== "completed" &&
            !isAtDesk(m, id) &&
            !isHeadingTo(m, "desk"))
        )
          next = moveTo(next, id, "desk", action.from?.[id], action.instant)
      }
      return next
    }
    case "liveUpdate": {
      if (state.mode !== "live") return state
      const live = action.state
      // The first response is a baseline: nothing to replay, nothing to log.
      const baseline = state.live === null
      const handoffs = new Set(handoffsBetween(state.live, live))
      let next: OfficeState = { ...state, live }
      for (const { id } of officeEmployees) {
        const entry = live.employees[id]
        const from = action.from?.[id]
        if (next.statuses[id] !== entry.status)
          next = applyStatus(
            next,
            id,
            entry.status,
            baseline ? null : liveStatusMessage(id, entry),
            from,
            action.instant,
          )
        if (
          next.handoffs[id] &&
          (entry.status === "working" || entry.status === "failed")
        )
          next = dropHandoff(next, id)
        next = placeLive(next, id, entry, from, action.instant)
        if (handoffs.has(id))
          next = startHandoff(next, id, entry, action.instant)
      }
      return next
    }
    case "handoffDepart": {
      const h = state.handoffs[action.id]
      if (!h || h.id !== action.handoff || h.phase !== "celebrating")
        return state
      if (state.statuses[action.id] === "working")
        return dropHandoff(state, action.id)
      const moved = walkTo(
        state,
        action.id,
        "handoff",
        h.stop,
        action.from,
        false,
      )
      if (moved.movement[action.id] === state.movement[action.id])
        return dropHandoff(state, action.id)
      return {
        ...moved,
        handoffs: { ...moved.handoffs, [action.id]: { ...h, phase: "out" } },
      }
    }
    case "handoffReturn": {
      const h = state.handoffs[action.id]
      if (!h || h.id !== action.handoff || h.phase !== "at-door") return state
      return moveTo(
        dropHandoff(state, action.id),
        action.id,
        "desk",
        action.from,
        false,
      )
    }
    case "habitDone": {
      const h = state.habits[action.id]
      return h && h.seq === action.seq ? dropHabit(state, action.id) : state
    }
    case "dropDone":
      return state.drops.some((d) => d.seq === action.seq)
        ? { ...state, drops: state.drops.filter((d) => d.seq !== action.seq) }
        : state
  }
}
