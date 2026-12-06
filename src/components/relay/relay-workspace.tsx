"use client"

import { useState } from "react"

import Link from "next/link"

import { PLATFORM_LABEL, formatTicketNumber } from "@/lib/tickets/types"
import type { TimelineItem } from "@/lib/relay/history"
import type {
  ChannelAccount,
  PublicationRecord,
  RelayPlatform,
} from "@/lib/relay/types"
import { ATTENTION_LABEL, statusLabel } from "@/lib/relay/types"
import type { ScheduleRecord } from "@/lib/tempo/types"
import { SCHEDULE_STATE_LABEL } from "@/lib/tempo/types"
import { errorText, formatInZone } from "@/lib/tempo/ui"

import { ErrorNote, panel, useQuery } from "../schedule/shared"
import { relayTime, useOwnerTimeZone } from "./owner-time"
import { RelayPackage } from "./relay-package"
import { RelayPrepare } from "./relay-prepare"

export interface Overview {
  mode: { demo: boolean; reason: string }
  installed: boolean
  labels: { mock: string; simulated: string }
  channels: ChannelAccount[]
  candidates: {
    schedule: ScheduleRecord
    channelId: string | null
    openPublicationId: string | null
  }[]
  publications: PublicationRecord[]
  counts: Record<PublicationRecord["status"], number>
  activity: (TimelineItem & {
    publicationId: string
    platform: RelayPlatform
    channelId: string
    productName: string
  })[]
}

const QUEUES: {
  status: PublicationRecord["status"]
  title: string
  empty: string
}[] = [
  {
    status: "needs_attention",
    title: "Needs Attention",
    empty: "Nothing needs attention.",
  },
  {
    status: "prepared",
    title: "Packages prepared",
    empty: "No prepared packages.",
  },
  {
    status: "exported",
    title: "Exported",
    empty: "No exported packages waiting for a simulation.",
  },
  {
    status: "simulated",
    title: "Simulated",
    empty: "No simulated outcomes yet.",
  },
  {
    status: "retracted",
    title: "Retracted",
    empty: "Nothing has been retracted.",
  },
]

export const STATUS_TONE: Record<PublicationRecord["status"], string> = {
  prepared: "border-sky-500/40 bg-sky-500/10 text-sky-900 dark:text-sky-100",
  exported:
    "border-amber-500/50 bg-amber-500/15 text-amber-950 dark:text-amber-100",
  simulated:
    "border-violet-500/50 bg-violet-500/10 text-violet-950 dark:text-violet-100",
  needs_attention: "border-destructive/50 bg-destructive/10 text-destructive",
  retracted:
    "border-stone-500/50 bg-stone-500/10 text-stone-900 dark:text-stone-100",
}

export function StatusBadge({
  status,
  simulationRef = null,
}: {
  status: PublicationRecord["status"]
  simulationRef?: string | null
}) {
  return (
    <span
      className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_TONE[status]}`}
    >
      {statusLabel({ status, simulationRef })}
    </span>
  )
}

export function DemoBadge() {
  return (
    <span className="inline-flex rounded border border-dashed border-violet-500/60 px-1.5 py-0.5 text-[0.7rem] font-semibold tracking-wide text-violet-800 dark:text-violet-200">
      DEMO
    </span>
  )
}

/**
 * Relay (DV-007B1): mock-first publishing preparation. Every channel is a
 * simulated demo channel; nothing is ever published. Writes are available
 * only in the isolated demo environment (the server decides).
 */
export function RelayWorkspace() {
  const [refresh, setRefresh] = useState(0)
  const [announcement, setAnnouncement] = useState("")
  const [candidate, setCandidate] = useState<string | null>(null)
  const [publication, setPublication] = useState<string | null>(null)
  const zone = useOwnerTimeZone()
  const overview = useQuery<Overview>("/api/relay", refresh)

  function changed(message: string, openPublication?: string) {
    setAnnouncement(message)
    if (openPublication) {
      setCandidate(null)
      setPublication(openPublication)
    }
    setRefresh((r) => r + 1)
  }

  if (overview.error) return <ErrorNote text={errorText(overview.error)} />
  if (!overview.data) return <p role="status">Loading Relay…</p>
  const data = overview.data

  return (
    <div className="grid gap-6">
      <p
        id="relay-announcer"
        aria-live="polite"
        role="status"
        className="sr-only"
      >
        {announcement}
      </p>
      {data.mode.demo ? (
        <p className="rounded-md border border-dashed border-violet-500/60 bg-violet-500/10 p-3 text-sm">
          <strong>Isolated demo environment.</strong> Disposable database and
          temporary media. Simulated publishing is labelled{" "}
          <em>{data.labels.simulated}</em>.
        </p>
      ) : (
        <p className="rounded-md border bg-muted/50 p-3 text-sm">
          <strong>Read-only.</strong> {data.mode.reason}
        </p>
      )}
      {!data.installed && (
        <p className="rounded-md border bg-muted/50 p-3 text-sm">
          Relay&apos;s tables (migration 0010) aren&apos;t installed in this
          database, so no packages exist here.
        </p>
      )}
      {announcement && (
        <p
          className="rounded-md border bg-muted/50 p-2 text-sm"
          aria-hidden="true"
        >
          {announcement}
        </p>
      )}

      <section aria-labelledby="channels-title" className={panel}>
        <h2 id="channels-title" className="text-title">
          Demo channels
        </h2>
        <ul className="grid gap-3 sm:grid-cols-3">
          {data.channels.map((c) => (
            <li key={c.id} className="rounded-lg border p-3 text-sm">
              <p className="font-medium">{c.displayName}</p>
              <p className="mt-1 inline-flex rounded border border-dashed border-amber-600/60 px-1.5 py-0.5 text-[0.7rem] font-semibold tracking-wide text-amber-800 dark:text-amber-200">
                {data.labels.mock}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Synthetic id {c.accountId} · publishing method: simulation only
                · no credentials stored
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Relay summary">
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {[
            [
              "Ready to prepare",
              data.candidates.filter((c) => !c.openPublicationId).length,
            ],
            ["Packages prepared", data.counts.prepared],
            ["Exported", data.counts.exported],
            ["Simulated", data.counts.simulated],
            ["Needs Attention", data.counts.needs_attention],
            ["Retracted", data.counts.retracted],
          ].map(([label, n]) => (
            <li
              key={label}
              className="rounded-lg border bg-card p-3 text-card-foreground"
            >
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="text-title" aria-label={`${label}: ${n}`}>
                {n}
              </p>
            </li>
          ))}
        </ul>
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <div className="grid min-w-0 content-start gap-6">
          <section aria-labelledby="ready-title" className={panel}>
            <h2 id="ready-title" className="text-title">
              Ready to prepare ({data.candidates.length})
            </h2>
            <p className="text-xs text-muted-foreground">
              Active Tempo schedules. Preparing early is allowed; it is never
              permission to publish.
            </p>
            {data.candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No active schedules. Schedule an approved video in Tempo first.
              </p>
            ) : (
              <ul className="space-y-1">
                {data.candidates.map(
                  ({ schedule: s, channelId, openPublicationId }) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setPublication(null)
                          setCandidate(s.id)
                        }}
                        aria-label={`${s.display?.productName ?? "Scheduled video"}, ${PLATFORM_LABEL[s.platform]}, ${formatInZone(s.scheduledAt, s.ownerTimeZone)}, ${SCHEDULE_STATE_LABEL[s.state]}${openPublicationId ? ", package prepared" : ""}`}
                        className="w-full min-w-0 rounded-md border px-2 py-1.5 text-left text-xs focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <span className="block truncate font-medium">
                          {s.display?.productName ?? "Scheduled video"}
                        </span>
                        <span className="block">
                          {s.display
                            ? `${formatTicketNumber(s.display.ticketNumber)} · `
                            : ""}
                          {PLATFORM_LABEL[s.platform]} ·{" "}
                          {formatInZone(s.scheduledAt, s.ownerTimeZone)} ·{" "}
                          {SCHEDULE_STATE_LABEL[s.state]}
                          {!channelId ? " · no channel for this platform" : ""}
                          {openPublicationId ? " · package prepared" : ""}
                        </span>
                      </button>
                    </li>
                  ),
                )}
              </ul>
            )}
          </section>

          {QUEUES.map((q) => {
            const items = data.publications.filter((p) => p.status === q.status)
            return (
              <section key={q.status} aria-label={q.title} className={panel}>
                <h2 className="text-title">
                  {q.title} ({data.counts[q.status]})
                </h2>
                {items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{q.empty}</p>
                ) : (
                  <ul className="space-y-1">
                    {items.map((p) => {
                      const channel = data.channels.find(
                        (c) => c.id === p.channelId,
                      )
                      return (
                        <li key={p.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setCandidate(null)
                              setPublication(p.id)
                            }}
                            aria-label={`DEMO package: ${p.display?.productName ?? "video"}, ${channel?.displayName ?? p.channelId}, ${statusLabel(p)}`}
                            className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            <DemoBadge />
                            <span className="min-w-0 flex-1 truncate font-medium">
                              {p.display?.productName ?? "Video"} ·{" "}
                              {channel?.displayName ??
                                PLATFORM_LABEL[p.platform]}
                            </span>
                            <StatusBadge
                              status={p.status}
                              simulationRef={p.simulationRef}
                            />
                            {p.attentionReason && (
                              <span className="basis-full text-destructive">
                                {ATTENTION_LABEL[p.attentionReason]}
                              </span>
                            )}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            )
          })}

          <section aria-label="Recent activity" className={panel}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-title">Recent activity</h2>
              <Link
                href="/relay/history"
                className="text-sm underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
              >
                Open publication history
              </Link>
            </div>
            {data.activity.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No Relay activity yet.
              </p>
            ) : (
              <ol className="space-y-1 text-xs">
                {data.activity.map((e) => (
                  <li key={e.key} className="rounded border px-2 py-1">
                    <span className="font-medium">{e.productName}</span> ·{" "}
                    {data.channels.find((c) => c.id === e.channelId)
                      ?.displayName ?? e.channelId}{" "}
                    · {e.label}
                    {e.detail ? ` — ${e.detail}` : ""}
                    <span className="block text-muted-foreground">
                      {relayTime(e.at, zone)}
                      {e.shortRequestId
                        ? ` · request ${e.shortRequestId}`
                        : ""}{" "}
                      · DEMO
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        <div className="grid min-w-0 content-start gap-6">
          {candidate && (
            <div className={panel}>
              <RelayPrepare
                key={`${candidate}:${refresh}`}
                scheduleId={candidate}
                demo={data.mode.demo && data.installed}
                onPrepared={changed}
                onClose={() => setCandidate(null)}
              />
            </div>
          )}
          {publication && (
            <div className={panel}>
              <RelayPackage
                key={publication}
                id={publication}
                demo={data.mode.demo && data.installed}
                simulatedLabel={data.labels.simulated}
                mockLabel={data.labels.mock}
                refresh={refresh}
                onChanged={changed}
                onClose={() => setPublication(null)}
              />
            </div>
          )}
          {!candidate && !publication && (
            <p className="text-sm text-muted-foreground">
              Choose a schedule to prepare a package, or a package to preview
              it.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
