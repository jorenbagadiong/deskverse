/**
 * The status card's view-model (DV-002C): everything the card, the hover
 * tooltip and the detail panel show about one employee, computed in one
 * place so they can never disagree. Pure; tested in
 * tests/status-card.test.ts. Demo mode reads the simulated task copy from
 * src/config/office.ts; Live mode (Phase 2) will fill the same shape from
 * the database.
 */
import { statusMeta, type EmployeeStatus } from "@/config/employee-status"
import { getOfficeEmployee, type OfficeEmployeeId } from "@/config/office"

import {
  ACTIVITY_LABEL,
  activityOf,
  locationLabel,
  type Activity,
} from "./office-movement"
import type { OfficeState } from "./office-simulation"

export type OfficeMode = "demo" | "live"

export type CardLink = { label: string; href: string }

export type StatusCardModel = {
  id: OfficeEmployeeId
  name: string
  role: string
  agentTitle: string
  mode: OfficeMode
  status: EmployeeStatus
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
  return {
    id,
    name: employee.name,
    role: employee.role,
    agentTitle: employee.agentTitle,
    mode: "demo",
    status,
    statusLabel: statusMeta[status].label,
    rightNow: employee.tasks[status],
    location: locationLabel(movement),
    activity,
    activityLabel: ACTIVITY_LABEL[activity],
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

/** The hover tooltip: name and one short status line. */
export function tooltipLine(model: StatusCardModel) {
  const where =
    model.activity === "at-desk"
      ? ""
      : ` · ${model.activityLabel.toLowerCase()}`
  return `${model.statusLabel}${where}`
}
