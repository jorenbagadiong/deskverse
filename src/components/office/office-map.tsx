import { Info } from "lucide-react"

import { EmployeeAvatar } from "@/components/employees/employee-card"
import {
  StatusBadge,
  type StatusDetail,
} from "@/components/employees/status-badge"
import type { Insets } from "@/lib/office-art/camera"
import type { EmployeeStatus } from "@/config/employee-status"
import {
  officeEmployees,
  ROOMS,
  type OfficeEmployeeId,
  type RoomId,
} from "@/config/office"
import {
  activityOf,
  locationLabel,
  roomOf,
  type Movement,
} from "@/lib/office-movement"
import { cn } from "@/lib/utils"

/** Plan rows, back to front, like the office seen from above. */
export const MAP_ROWS: readonly (readonly RoomId[])[] = [
  ["scout", "quill", "pixel", "vera"],
  ["meeting", "pantry", "lounge", "reception"],
  ["ledger", "relay", "tempo"],
]

/**
 * Floor plan of the office: the private offices in pipeline order around the
 * shared rooms, one button per employee (in their own office) and who else is
 * in each room right now. A view next to the canvas office, fully operable
 * without the canvas.
 */
export function OfficeMap({
  statuses,
  movement,
  selectedId,
  onSelect,
  notice,
  details = {},
  insets,
}: {
  /** Live: "Needs you" or "Blocked" for waiting colleagues. */
  details?: Partial<Record<OfficeEmployeeId, StatusDetail>>
  /** The overlay panels' space: the plan stays in the free area between them. */
  insets?: Insets
  statuses: Record<OfficeEmployeeId, EmployeeStatus>
  movement?: Record<OfficeEmployeeId, Movement>
  selectedId: OfficeEmployeeId | null
  onSelect: (id: OfficeEmployeeId) => void
  notice?: string
}) {
  // Visitors: anyone away from their desk who is in this room right now.
  const visitors = (room: RoomId) =>
    movement
      ? officeEmployees.filter(
          (e) =>
            activityOf(movement[e.id]) !== "at-desk" &&
            roomOf(movement[e.id]) === room &&
            e.id !== room,
        )
      : []
  const away = movement
    ? officeEmployees.filter(
        (e) =>
          activityOf(movement[e.id]) !== "at-desk" &&
          roomOf(movement[e.id]) === "operations",
      )
    : []

  return (
    <div
      data-floor-plan=""
      className="flex h-full flex-col gap-3 overflow-y-auto p-4 pt-14 pb-20 sm:p-6 sm:pt-14 sm:pb-20"
      style={
        insets
          ? {
              paddingTop: insets.top + 8,
              paddingRight: insets.right + 12,
              paddingBottom: insets.bottom + 12,
              paddingLeft: insets.left + 12,
            }
          : undefined
      }
    >
      {notice ? (
        <p className="flex items-start gap-2 rounded-lg bg-surface/90 p-3 text-sm ring-1 ring-border">
          <Info
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-primary"
          />
          {notice}
        </p>
      ) : null}
      {MAP_ROWS.map((row, i) => (
        <div
          key={i}
          className={cn(
            "grid gap-2",
            row.length === 4 ? "sm:grid-cols-4" : "sm:grid-cols-3",
          )}
        >
          {row.map((room) => {
            const def = ROOMS[room]
            const owner =
              def.kind === "private"
                ? officeEmployees.find((e) => e.id === room)
                : undefined
            const here = visitors(room)
            return (
              <section
                key={room}
                aria-labelledby={`map-room-${room}`}
                className={cn(
                  "flex flex-col gap-2 rounded-2xl border border-dashed border-border bg-surface/40 p-3",
                  def.kind === "private" && "bg-(--employee)/8",
                )}
                style={
                  owner
                    ? ({
                        "--employee": `var(${owner.colorToken})`,
                      } as React.CSSProperties)
                    : undefined
                }
              >
                <h3 id={`map-room-${room}`} className="text-sm font-semibold">
                  {def.name}
                  <span className="sr-only"> · {def.description}</span>
                </h3>
                {owner ? (
                  <button
                    type="button"
                    aria-pressed={owner.id === selectedId}
                    onClick={() => onSelect(owner.id)}
                    className={cn(
                      "flex w-full flex-col items-start gap-2 rounded-xl border-2 bg-surface/80 p-2.5 text-left transition-colors",
                      owner.id === selectedId
                        ? "border-primary bg-surface"
                        : "border-border hover:border-input",
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <EmployeeAvatar employee={owner} className="size-8" />
                      <span>
                        <span className="block text-sm font-semibold">
                          {owner.name}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {owner.agentTitle}
                        </span>
                      </span>
                    </span>
                    <StatusBadge
                      status={statuses[owner.id]}
                      detail={details[owner.id]}
                    />
                    {movement &&
                    activityOf(movement[owner.id]) !== "at-desk" ? (
                      <span className="text-xs text-muted-foreground">
                        {locationLabel(movement[owner.id])}
                      </span>
                    ) : null}
                  </button>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {def.description}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  {here.length === 0
                    ? owner
                      ? "No visitors."
                      : "Nobody here right now."
                    : `Here now: ${here.map((p) => p.name).join(", ")}`}
                </p>
              </section>
            )
          })}
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        {away.length === 0
          ? "Nobody in the hallways."
          : `In the hallways: ${away.map((p) => p.name).join(", ")}`}
      </p>
    </div>
  )
}
