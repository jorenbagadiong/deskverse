"use client"

import { useId, useRef, useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import { PLATFORM_LABEL, type TicketPlatform } from "@/lib/tickets/types"
import { isValidTimeZone } from "@/lib/tempo/time"
import type { ScheduleRecord, TempoSettings } from "@/lib/tempo/types"
import { errorText, formatInZone, RequestIds } from "@/lib/tempo/ui"
import type { previewSchedule } from "@/server/tempo/store"

import { api, Confirm, control, ErrorNote, labelClass } from "./shared"

type Preview = Awaited<ReturnType<typeof previewSchedule>>

export interface Target {
  deliverableId: string
  ticketId: string
  productId: string
  platform: TicketPlatform
  name: string
}

let zones: string[] | null = null
const allZones = () =>
  (zones ??= [...Intl.supportedValuesOf("timeZone"), "UTC"].sort())

/**
 * Time entry with a server preview, used for scheduling, rescheduling and
 * reconfirming. The preview is advisory and reserves nothing; confirming
 * sends one request with a stable request ID, and the server rechecks.
 */
export function ScheduleForm({
  mode,
  target,
  settings,
  schedule,
  decisionId,
  onDone,
  onClose,
}: {
  mode: "create" | "reschedule" | "reconfirm"
  target: Target
  settings: TempoSettings
  schedule?: ScheduleRecord
  /** The approval the owner reviewed (create and reconfirm). */
  decisionId?: string
  onDone: (scheduleId: string, message: string) => void
  onClose: () => void
}) {
  const id = useId()
  const [localDate, setLocalDate] = useState(schedule?.localDate ?? "")
  const [localTime, setLocalTime] = useState(schedule?.localTime ?? "")
  const [timeZone, setTimeZone] = useState(
    schedule?.timeZone ?? settings.ownerTimeZone,
  )
  const [offset, setOffset] = useState<number | undefined>(
    schedule?.utcOffsetMinutes,
  )
  const [priority, setPriority] = useState(schedule?.priority ?? "normal")
  const [reviewed, setReviewed] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const ids = useRef(new RequestIds())

  const time = {
    localDate,
    localTime,
    timeZone,
    ...(offset === undefined ? {} : { offsetMinutes: offset }),
  }
  const complete = Boolean(localDate && localTime && isValidTimeZone(timeZone))
  const title =
    mode === "create"
      ? `Schedule ${target.name}`
      : mode === "reschedule"
        ? `Reschedule ${target.name}`
        : `Reconfirm ${target.name}`

  async function check(e?: FormEvent) {
    e?.preventDefault()
    setError("")
    try {
      const result = await api<Preview>("/api/schedule/preview", {
        body: {
          deliverableId: target.deliverableId,
          ticketId: target.ticketId,
          productId: target.productId,
          ...(complete ? time : {}),
          ...(schedule ? { excludeScheduleId: schedule.id } : {}),
          count: 5,
        },
      })
      setPreview(result)
      const candidates = result.requested?.candidates ?? []
      if (
        candidates.length &&
        !candidates.some((c) => c.offsetMinutes === offset)
      )
        setOffset(undefined)
    } catch (err) {
      setError(errorText(err))
    }
  }

  function use(s: Preview["suggestions"][number]) {
    setLocalDate(s.quotaDate)
    setLocalTime(s.ownerLocalTime)
    setTimeZone(settings.ownerTimeZone)
    setOffset(undefined)
    setPreview(null)
  }

  async function submit() {
    setBusy(true)
    setError("")
    const body =
      mode === "create"
        ? {
            ...time,
            ticketId: target.ticketId,
            productId: target.productId,
            deliverableId: target.deliverableId,
            expectedDecisionId: decisionId,
            platform: target.platform,
            priority,
          }
        : mode === "reschedule"
          ? { ...time, expectedRevision: schedule!.revision, priority }
          : {
              ...time,
              expectedRevision: schedule!.revision,
              expectedDecisionId: decisionId,
            }
    const path =
      mode === "create"
        ? "/api/schedule"
        : `/api/schedule/${schedule!.id}/${mode}`
    try {
      const result = await api<{ schedule: ScheduleRecord; replayed: boolean }>(
        path,
        { body: { ...body, requestId: ids.current.for({ path, body }) } },
      )
      ids.current.settle()
      onDone(
        result.schedule.id,
        `${target.name}: ${
          mode === "create"
            ? "scheduled"
            : mode === "reschedule"
              ? "rescheduled"
              : "reconfirmed"
        } for ${formatInZone(result.schedule.scheduledAt, result.schedule.ownerTimeZone)} (${result.schedule.ownerTimeZone}). Scheduled — Not Published.`,
      )
    } catch (err) {
      // A definite refusal settles the request; an uncertain one keeps its ID.
      if (!(err as { uncertain?: boolean }).uncertain) ids.current.settle()
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const requested = preview?.requested
  const ambiguous = requested?.candidates?.length ? requested.candidates : null
  return (
    <article aria-labelledby={`${id}-title`} className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 id={`${id}-title`} className="text-title">
          {title}
        </h3>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      {schedule && (
        <p className="text-sm text-muted-foreground">
          Currently {formatInZone(schedule.scheduledAt, schedule.ownerTimeZone)}{" "}
          ({schedule.ownerTimeZone}), entered as {schedule.localDate}{" "}
          {schedule.localTime} {schedule.timeZone}.
        </p>
      )}
      <form onSubmit={check} className="grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>
          Publishing platform
          <select
            className={control}
            value={target.platform}
            disabled
            aria-describedby={`${id}-platform`}
          >
            <option value={target.platform}>
              {PLATFORM_LABEL[target.platform]}
            </option>
          </select>
          <span id={`${id}-platform`} className="text-xs text-muted-foreground">
            The platform this video was produced and approved for.
          </span>
        </label>
        <label className={labelClass}>
          Time zone (IANA)
          <input
            className={control}
            list={`${id}-zones`}
            value={timeZone}
            onChange={(e) => {
              setTimeZone(e.target.value)
              setOffset(undefined)
            }}
            aria-invalid={!isValidTimeZone(timeZone)}
            required
          />
          <datalist id={`${id}-zones`}>
            {allZones().map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </label>
        <label className={labelClass}>
          Date
          <input
            type="date"
            className={control}
            value={localDate}
            onChange={(e) => {
              setLocalDate(e.target.value)
              setOffset(undefined)
            }}
            required
          />
        </label>
        <label className={labelClass}>
          Local time
          <input
            type="time"
            step={60}
            className={control}
            value={localTime}
            onChange={(e) => {
              setLocalTime(e.target.value)
              setOffset(undefined)
            }}
            required
          />
        </label>
        {mode !== "reconfirm" && (
          <label className={labelClass}>
            Priority
            <select
              className={control}
              value={priority}
              onChange={(e) => setPriority(e.target.value as typeof priority)}
            >
              <option value="low">Low</option>
              <option value="normal">Normal</option>
              <option value="high">High</option>
            </select>
          </label>
        )}
        <div className="flex items-end">
          <Button type="submit" variant="outline">
            Check availability
          </Button>
        </div>
      </form>

      {ambiguous && (
        <fieldset className="space-y-1 rounded-md border p-3 text-sm">
          <legend className="px-1 font-medium">
            This time happens twice — choose one
          </legend>
          {ambiguous.map((c) => (
            <label key={c.offsetMinutes} className="flex items-center gap-2">
              <input
                type="radio"
                name={`${id}-offset`}
                checked={offset === c.offsetMinutes}
                onChange={() => setOffset(c.offsetMinutes)}
              />
              UTC offset {c.offsetMinutes / 60 >= 0 ? "+" : ""}
              {c.offsetMinutes / 60} h (
              {new Date(c.scheduledAt).toISOString().slice(11, 16)} UTC)
            </label>
          ))}
        </fieldset>
      )}

      {preview && (
        <section
          aria-label="Availability preview"
          className="space-y-2 rounded-md border p-3 text-sm"
        >
          <p className="text-xs text-muted-foreground">
            Preview only: it reserves nothing, and confirming rechecks approval,
            windows and limits on the server.
          </p>
          {preview.eligibility && !preview.eligibility.eligible && (
            <ErrorNote text="This video isn't eligible for scheduling right now." />
          )}
          {requested &&
            (requested.ok ? (
              <p role="status">
                Available:{" "}
                {formatInZone(requested.scheduledAt!, settings.ownerTimeZone)} (
                {settings.ownerTimeZone}), owner day {requested.quotaDate}.
              </p>
            ) : (
              <p role="status" className="text-destructive">
                {requested.problem}
              </p>
            ))}
          <p>
            Limits: {preview.settings.dailyLimit} per owner day across all
            platforms
            {preview.settings.platformLimits[target.platform] !== undefined &&
              `, ${preview.settings.platformLimits[target.platform]} for ${PLATFORM_LABEL[target.platform]}`}
            .{" "}
            {preview.settings.windows.length
              ? `Windows: ${preview.settings.windows
                  .map(
                    (w) =>
                      `${w.days.map((d) => "SMTWTFS"[d]).join("")} ${w.start}–${w.end}`,
                  )
                  .join("; ")} (${preview.settings.ownerTimeZone}).`
              : "No publishing windows: any time."}
          </p>
          {preview.suggestions.length > 0 && (
            <div>
              <p className="font-medium">Open slots</p>
              <ul className="flex flex-wrap gap-2">
                {preview.suggestions.map((s) => (
                  <li key={s.scheduledAt}>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => use(s)}
                    >
                      Use {formatInZone(s.scheduledAt, settings.ownerTimeZone)}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {mode === "reconfirm" && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={reviewed}
            onChange={(e) => setReviewed(e.target.checked)}
          />
          I reviewed the invalidation reason, the current approval and this
          exact video, and I want this schedule to become active again.
        </label>
      )}

      {error && <ErrorNote text={error} />}
      <Confirm
        trigger={
          busy
            ? "Saving…"
            : mode === "create"
              ? "Schedule…"
              : mode === "reschedule"
                ? "Reschedule…"
                : "Reconfirm…"
        }
        title={title}
        disabled={
          busy ||
          !complete ||
          (mode === "reconfirm" && !reviewed) ||
          Boolean(ambiguous && offset === undefined)
        }
        confirmLabel={
          mode === "create"
            ? "Confirm schedule"
            : mode === "reschedule"
              ? "Confirm reschedule"
              : "Confirm reconfirmation"
        }
        onConfirm={submit}
        description={
          <>
            <p>
              {target.name} on {PLATFORM_LABEL[target.platform]} at {localDate}{" "}
              {localTime} ({timeZone}
              {offset === undefined ? "" : `, UTC offset ${offset / 60} h`}).
            </p>
            <p>
              The server rechecks approval, windows and limits. Scheduled never
              means Published.
            </p>
          </>
        }
      />
    </article>
  )
}
