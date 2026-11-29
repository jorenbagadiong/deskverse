"use client"

import { useEffect, useState, type ReactNode } from "react"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { formatTicketNumber, PLATFORM_LABEL } from "@/lib/tickets/types"
import { SCHEDULE_STATE_LABEL, type ScheduleRecord } from "@/lib/tempo/types"
import { ApiError, formatInZone, STATE_TONE } from "@/lib/tempo/ui"

export const panel =
  "min-w-0 space-y-4 rounded-xl border bg-card p-4 text-card-foreground"
export const control =
  "w-full rounded-md border bg-background px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-ring"
export const labelClass = "grid gap-1 text-sm"

/** JSON request to a local Deskverse API; every failure becomes an ApiError. */
export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      cache: "no-store",
      signal: init.signal,
      ...(init.body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(init.body),
          }),
    })
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error
    throw new ApiError(0, "network", "The connection was interrupted.")
  }
  let body: Record<string, unknown> = {}
  try {
    body = await response.json()
  } catch {
    // Non-JSON (e.g. a proxy error page): keep the status only.
  }
  if (!response.ok)
    throw new ApiError(
      response.status,
      String(body.error ?? "error"),
      String(body.message ?? "The request failed."),
      (body.issues as ApiError["issues"]) ?? [],
    )
  return body as T
}

/** GET with abort on change; `refresh` re-fetches. */
export function useQuery<T>(path: string | null, refresh: number) {
  const [state, setState] = useState<{
    path: string | null
    data?: T
    error?: ApiError
  }>({ path: null })
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    api<T>(path, { signal: controller.signal }).then(
      (data) => setState({ path, data }),
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({
            path,
            error:
              error instanceof ApiError
                ? error
                : new ApiError(0, "network", "Request failed."),
          })
      },
    )
    return () => controller.abort()
  }, [path, refresh])
  return state.path === path
    ? state
    : { path, data: undefined, error: undefined }
}

export function StateBadge({ state }: { state: ScheduleRecord["state"] }) {
  return (
    <span
      className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATE_TONE[state]}`}
    >
      {SCHEDULE_STATE_LABEL[state]}
    </span>
  )
}

export function scheduleName(s: ScheduleRecord) {
  return s.display?.productName ?? "Scheduled video"
}

/** One compact, keyboard-reachable line for lists and calendar cells. */
export function ScheduleButton({
  schedule,
  onOpen,
  compact = false,
}: {
  schedule: ScheduleRecord
  onOpen: (id: string) => void
  compact?: boolean
}) {
  const time = formatInZone(schedule.scheduledAt, schedule.ownerTimeZone)
  const ticket = schedule.display
    ? `${formatTicketNumber(schedule.display.ticketNumber)} · `
    : ""
  return (
    <button
      type="button"
      onClick={() => onOpen(schedule.id)}
      aria-label={`${scheduleName(schedule)}, ${ticket}${PLATFORM_LABEL[schedule.platform]}, ${time} ${schedule.ownerTimeZone}, ${SCHEDULE_STATE_LABEL[schedule.state]}`}
      className={`w-full min-w-0 rounded-md border px-2 py-1 text-left text-xs focus-visible:outline-2 focus-visible:outline-ring ${STATE_TONE[schedule.state]}`}
    >
      <span className="block truncate font-medium">
        {scheduleName(schedule)}
      </span>
      {compact ? (
        <span className="block truncate">
          {schedule.localTime} · {PLATFORM_LABEL[schedule.platform]}
        </span>
      ) : (
        <span className="block">
          {ticket}
          {PLATFORM_LABEL[schedule.platform]} · {time} ({schedule.ownerTimeZone}
          ){schedule.priority === "high" ? " · High priority" : ""}
          {" · "}
          {SCHEDULE_STATE_LABEL[schedule.state]}
        </span>
      )}
    </button>
  )
}

export function Confirm({
  trigger,
  title,
  description,
  confirmLabel,
  onConfirm,
  disabled,
  variant = "default",
}: {
  trigger: ReactNode
  title: string
  description: ReactNode
  confirmLabel: string
  onConfirm: () => void
  disabled?: boolean
  variant?: "default" | "destructive"
}) {
  const [open, setOpen] = useState(false)
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button disabled={disabled} variant={variant}>
          {trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-h-[85dvh] overflow-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">{description}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <Button
            variant={variant}
            onClick={() => {
              setOpen(false)
              onConfirm()
            }}
          >
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ErrorNote({ text }: { text: string }) {
  return (
    <p
      role="alert"
      className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive"
    >
      {text}
    </p>
  )
}
