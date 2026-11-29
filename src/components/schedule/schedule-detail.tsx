"use client"

import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { formatTicketNumber, PLATFORM_LABEL } from "@/lib/tickets/types"
import {
  INVALIDATION_LABEL,
  SCHEDULE_STATE_LABEL,
  type ScheduleEvent,
  type ScheduleRecord,
  type TempoSettings,
} from "@/lib/tempo/types"
import {
  blockers,
  errorText,
  formatInZone,
  INVALIDATION_HELP,
  RequestIds,
} from "@/lib/tempo/ui"
import type { approvalEligibility } from "@/server/approvals/store"

import { ScheduleForm } from "./schedule-form"
import {
  api,
  Confirm,
  control,
  ErrorNote,
  labelClass,
  scheduleName,
  StateBadge,
  useQuery,
} from "./shared"

type Live = Awaited<ReturnType<typeof approvalEligibility>>
type Verified = {
  schedule: ScheduleRecord
  state: ScheduleRecord["state"]
  reasons: string[]
  invalidatedNow: boolean
}

const EVENT_LABEL: Record<ScheduleEvent["kind"], string> = {
  created: "Scheduled",
  rescheduled: "Rescheduled",
  cancelled: "Cancelled",
  superseded: "Superseded",
  invalidated: "Needs attention",
  reconfirmed: "Reconfirmed by the owner",
}

export function ScheduleDetail({
  id,
  settings,
  refresh,
  onChanged,
  onClose,
}: {
  id: string
  settings: TempoSettings
  refresh: number
  onChanged: (message: string) => void
  onClose: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const { data, error } = useQuery<{
    schedule: ScheduleRecord
    history: ScheduleEvent[]
  }>(`/api/schedule/${id}`, refresh)
  const [action, setAction] = useState<
    "" | "reschedule" | "reconfirm" | "cancel"
  >("")
  const [verified, setVerified] = useState<Verified | null>(null)
  const [live, setLive] = useState<Live | null>(null)
  const [reason, setReason] = useState("")
  const [problem, setProblem] = useState("")
  const [busy, setBusy] = useState(false)
  const cancelIds = useRef(new RequestIds())

  // Move focus to the heading once per opened schedule, after it has loaded
  // (the heading doesn't exist while "Loading schedule…" is shown).
  const focusedFor = useRef("")
  const loaded = data?.schedule.id
  useEffect(() => {
    if (loaded === id && focusedFor.current !== id) {
      focusedFor.current = id
      heading.current?.focus()
    }
  }, [id, loaded])

  if (error) return <ErrorNote text={errorText(error)} />
  if (!data) return <p role="status">Loading schedule…</p>
  const s = data.schedule
  const active = s.status === "scheduled"
  const target = {
    deliverableId: s.deliverableId,
    ticketId: s.ticketId,
    productId: s.productId,
    platform: s.platform,
    name: scheduleName(s),
  }

  async function verify() {
    setBusy(true)
    setProblem("")
    try {
      const result = await api<Verified>(`/api/schedule/${s.id}/verify`, {
        method: "POST",
      })
      setVerified(result)
      onChanged(
        result.reasons.length
          ? `${scheduleName(s)}: eligibility blocked (${result.reasons.join(", ")}). Marked Needs Attention.`
          : `${scheduleName(s)}: current approval and MP4 verified.`,
      )
    } catch (err) {
      setProblem(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  async function loadApproval() {
    setProblem("")
    try {
      setLive(await api<Live>(`/api/approvals/${s.deliverableId}`))
      setAction("reconfirm")
    } catch (err) {
      setProblem(errorText(err))
    }
  }

  async function cancel() {
    setBusy(true)
    setProblem("")
    const body = { expectedRevision: s.revision, reason }
    try {
      await api(`/api/schedule/${s.id}/cancel`, {
        body: { ...body, requestId: cancelIds.current.for(body) },
      })
      cancelIds.current.settle()
      setAction("")
      onChanged(`${scheduleName(s)}: cancelled. Its slot is free again.`)
    } catch (err) {
      if (!(err as { uncertain?: boolean }).uncertain)
        cancelIds.current.settle()
      setProblem(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const liveBlockers = live ? blockers(live) : []
  return (
    <article aria-labelledby="schedule-detail-title" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h2
            id="schedule-detail-title"
            ref={heading}
            tabIndex={-1}
            className="text-title focus:outline-none"
          >
            {scheduleName(s)}
          </h2>
          <p className="text-sm text-muted-foreground">
            {s.display &&
              `${formatTicketNumber(s.display.ticketNumber)} · ${s.display.ticketTitle} · `}
            {PLATFORM_LABEL[s.platform]} · Pixel v{s.deliverableVersion} · Vera
            review v{s.reviewVersion}
          </p>
        </div>
        <Button variant="ghost" onClick={onClose}>
          Close details
        </Button>
      </div>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">State</dt>
          <dd>
            <StateBadge state={s.state} />
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            Owner time ({s.ownerTimeZone})
          </dt>
          <dd>
            {formatInZone(s.scheduledAt, s.ownerTimeZone)} · owner day{" "}
            {s.quotaDate}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Entered as</dt>
          <dd>
            {s.localDate} {s.localTime} {s.timeZone} (UTC
            {s.utcOffsetMinutes >= 0 ? "+" : ""}
            {s.utcOffsetMinutes / 60})
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Priority · revision</dt>
          <dd className="capitalize">
            {s.priority} · {s.revision}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Approval pinned</dt>
          <dd>
            {s.invalidationReason
              ? "No longer current"
              : "Exact human approval of this video"}{" "}
            <span className="text-xs text-muted-foreground">
              ({s.decisionId.slice(0, 8)})
            </span>
          </dd>
        </div>
      </dl>

      {s.state === "due" && (
        <p className="rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-sm">
          The scheduled time has been reached. That doesn&apos;t mean the video
          can be published: verify its current approval and MP4 first.
          Publishing belongs to the future Relay milestone.
        </p>
      )}
      {s.invalidationReason && (
        <div className="space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <p className="font-medium text-destructive">
            {INVALIDATION_LABEL[s.invalidationReason]}
          </p>
          <p>{INVALIDATION_HELP[s.invalidationReason]}</p>
          <p className="text-xs text-muted-foreground">
            Needs attention since{" "}
            {s.invalidatedAt &&
              formatInZone(s.invalidatedAt, settings.ownerTimeZone)}
            . It stays this way until you reconfirm or cancel, even if the
            change is reverted.
          </p>
        </div>
      )}
      {verified && (
        <p role="status" className="rounded-md border p-2 text-sm">
          {verified.reasons.length
            ? `Eligibility blocked: ${verified.reasons.join(", ")}. The schedule now needs attention.`
            : verified.state === "due"
              ? "Time reached · current approval and MP4 verified · awaiting Relay (nothing is published)."
              : verified.state === "needs_attention"
                ? "Still needs attention: reconfirm or cancel it."
                : "Current approval and MP4 verified. Scheduled — Not Published."}
        </p>
      )}
      {problem && <ErrorNote text={problem} />}

      <div className="flex flex-wrap gap-2">
        {active && (
          <Button variant="outline" disabled={busy} onClick={verify}>
            Verify now
          </Button>
        )}
        {active && !s.invalidatedAt && (
          <Button variant="outline" onClick={() => setAction("reschedule")}>
            Reschedule
          </Button>
        )}
        {active &&
          s.invalidatedAt &&
          s.invalidationReason !== "new_pixel_version" &&
          s.invalidationReason !== "product_removed" && (
            <Button variant="outline" onClick={loadApproval}>
              Review and reconfirm
            </Button>
          )}
        {active && (
          <Button variant="destructive" onClick={() => setAction("cancel")}>
            Cancel schedule
          </Button>
        )}
      </div>
      {!active && (
        <p className="text-sm text-muted-foreground">
          {SCHEDULE_STATE_LABEL[s.state]} schedules can&apos;t change. Their
          history is kept below.
        </p>
      )}

      {action === "reschedule" && (
        <ScheduleForm
          mode="reschedule"
          target={target}
          settings={settings}
          schedule={s}
          onClose={() => setAction("")}
          onDone={(_, message) => {
            setAction("")
            onChanged(message)
          }}
        />
      )}
      {action === "reconfirm" && live && (
        <section
          aria-label="Current approval"
          className="space-y-3 rounded-md border p-3"
        >
          <p className="text-sm">
            Current decision:{" "}
            {live.decision
              ? `${live.decision.kind} (${live.decision.id.slice(0, 8)})`
              : "none"}{" "}
            · Vera review v{live.review?.version ?? "—"} · Pixel v
            {live.candidate.version}
          </p>
          {liveBlockers.length ? (
            <>
              <p className="text-sm font-medium">
                This video can&apos;t be reconfirmed yet:
              </p>
              <ul className="list-disc pl-5 text-sm">
                {liveBlockers.map((b) => (
                  <li key={b.label}>
                    {b.label}. {b.detail}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <ScheduleForm
              mode="reconfirm"
              target={target}
              settings={settings}
              schedule={s}
              decisionId={live.decision!.id}
              onClose={() => setAction("")}
              onDone={(_, message) => {
                setAction("")
                setLive(null)
                onChanged(message)
              }}
            />
          )}
        </section>
      )}
      {action === "cancel" && (
        <section
          aria-label="Cancel schedule"
          className="space-y-2 rounded-md border p-3"
        >
          <label className={labelClass}>
            Reason (required)
            <textarea
              className={control}
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <Confirm
              trigger="Cancel this schedule…"
              title={`Cancel ${scheduleName(s)}?`}
              confirmLabel="Confirm cancellation"
              variant="destructive"
              disabled={busy || !reason.trim()}
              onConfirm={cancel}
              description={
                <p>
                  The slot on {s.quotaDate} is released. The schedule and its
                  history stay readable; a cancelled schedule can&apos;t be
                  reopened.
                </p>
              }
            />
            <Button variant="ghost" onClick={() => setAction("")}>
              Keep it
            </Button>
          </div>
        </section>
      )}

      <section aria-label="Schedule history" className="space-y-2">
        <h3 className="text-sm font-medium">History</h3>
        <ol className="space-y-1 text-sm">
          {data.history.map((e) => (
            <li key={e.id} className="rounded-md border px-2 py-1">
              <span className="font-medium">
                r{e.revision} · {EVENT_LABEL[e.kind]}
              </span>
              {e.reason && ` — ${INVALIDATION_LABEL[e.reason]}`}
              <span className="block text-xs text-muted-foreground">
                {formatInZone(e.createdAt, settings.ownerTimeZone)}
                {typeof e.details.reason === "string" &&
                  ` · ${e.details.reason}`}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </article>
  )
}
