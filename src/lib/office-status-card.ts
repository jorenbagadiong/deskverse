/**
 * The status card's view-model (DV-002C): everything the card, the hover
 * tooltip and the detail panel show about one employee, computed in one
 * place so they can never disagree. Pure; tested in
 * tests/status-card.test.ts. Demo mode reads the simulated task copy from
 * src/config/office.ts; Live mode (Phase 2) fills the same shape from the
 * database (GET /api/office/state, mapped in office-live-state.ts).
 */
import type { StatusDetail } from "@/components/employees/status-badge"
import { statusMeta, type EmployeeStatus } from "@/config/employee-status"
import { getOfficeEmployee, type OfficeEmployeeId } from "@/config/office"

import {
  ACTIVITY_LABEL,
  activityOf,
  locationLabel,
  type Activity,
} from "./office-movement"
import type { OfficeMode, OfficeState } from "./office-simulation"

export type { OfficeMode }

export type CardLink = { label: string; href: string }

export type StatusCardModel = {
  id: OfficeEmployeeId
  name: string
  role: string
  agentTitle: string
  mode: OfficeMode
  status: EmployeeStatus
  /** Live: waiting for the owner ("needs-you") or an earlier step ("blocked"). */
  statusDetail: StatusDetail | null
  statusLabel: string
  /** One line: what they are doing right now. */
  rightNow: string
  /** Where they are ("At workstation · Scout's office", "Walking to…"). */
  location: string
  activity: Activity
  activityLabel: string
  /** A ticket reference and title (Live mode), else null. */
  ticket: { reference: string; title: string; href: string } | null
  /** Progress with a count (Live mode), else null. */
  progress: { count: number; total: number; label: string } | null
  /** Why the owner is needed (Live mode), else null. */
  needsYou: string | null
  recent: { id: number; message: string }[]
  links: CardLink[]
}

/** Existing pages each employee's work lives on. */
const LINKS: Record<OfficeEmployeeId, CardLink[]> = {
  scout: [{ label: "Open tickets", href: "/tickets" }],
  quill: [{ label: "Open tickets", href: "/tickets" }],
  pixel: [{ label: "Open tickets", href: "/tickets" }],
  vera: [
    { label: "Approval inbox", href: "/approvals" },
    { label: "Open tickets", href: "/tickets" },
  ],
  tempo: [{ label: "Schedule", href: "/schedule" }],
  relay: [{ label: "Relay publishing", href: "/relay" }],
  ledger: [],
}

export function statusCardModel(
  state: OfficeState,
  id: OfficeEmployeeId,
): StatusCardModel {
  const employee = getOfficeEmployee(id)
  const status = state.statuses[id]
  const movement = state.movement[id]
  const activity = activityOf(movement)
  const common = {
    id,
    statusDetail: statusDetailOf(state, id),
    name: employee.name,
    role: employee.role,
    agentTitle: employee.agentTitle,
    status,
    statusLabel: statusMeta[status].label,
    location: locationLabel(movement),
    activity,
    activityLabel: ACTIVITY_LABEL[activity],
  }
  if (state.mode === "live") {
    const entry = state.live?.employees[id]
    if (!entry)
      return {
        ...common,
        mode: "live",
        rightNow: "Connecting to the live office…",
        ticket: null,
        progress: null,
        needsYou: null,
        recent: [],
        links: LINKS[id],
      }
    return {
      ...common,
      mode: "live",
      rightNow: entry.rightNow,
      ticket: entry.ticket,
      progress: entry.progress,
      needsYou: entry.needsYou,
      recent: entry.recent,
      links: entry.links,
    }
  }
  return {
    ...common,
    mode: "demo",
    rightNow: employee.tasks[status],
    ticket: null,
    progress: null,
    needsYou: null,
    recent: state.recent[id].map((entry) => ({
      id: entry.id,
      message: entry.message,
    })),
    links: LINKS[id],
  }
}

/**
 * "Agent title · role", or just one of them when they're the same (Pixel is
 * a "Video Creator" either way). Shared by the status card and detail panel.
 */
export function roleLine(model: { agentTitle: string; role: string }) {
  return model.agentTitle === model.role
    ? model.role
    : `${model.agentTitle} · ${model.role}`
}

/** Live: what a waiting employee waits for, as the badges and bubbles show it. */
export function statusDetailOf(
  state: OfficeState,
  id: OfficeEmployeeId,
): StatusDetail | null {
  if (state.mode !== "live" || state.statuses[id] !== "waiting") return null
  const waits = state.live?.employees[id]?.waitingFor
  return waits === "you" ? "needs-you" : waits === "blocked" ? "blocked" : null
}

/** The hover tooltip: name and one short status line. */
export function tooltipLine(model: StatusCardModel) {
  const where =
    model.activity === "at-desk"
      ? ""
      : ` · ${model.activityLabel.toLowerCase()}`
  const label =
    model.statusDetail === "needs-you"
      ? "Needs you"
      : model.statusDetail === "blocked"
        ? "Blocked"
        : model.statusLabel
  return `${label}${where}`
}
