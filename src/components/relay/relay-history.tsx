"use client"

import { useState, type FormEvent } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"

import { Button } from "@/components/ui/button"
import { DEMO_CHANNELS } from "@/lib/relay/channels"
import {
  HISTORY_MAX_OFFSET,
  HISTORY_PAGE_SIZE,
  HISTORY_SEARCH_MAX,
  historyQueryString,
  parseHistoryQuery,
  NO_FILTERS,
  type HistoryFilters,
  type TimelineItem,
} from "@/lib/relay/history"
import {
  PUBLICATION_STATUSES,
  PUBLICATION_STATUS_LABEL,
  RELAY_PLATFORMS,
  type PublicationRecord,
} from "@/lib/relay/types"
import { PLATFORM_LABEL, formatTicketNumber } from "@/lib/tickets/types"
import { errorText } from "@/lib/tempo/ui"

import {
  control,
  ErrorNote,
  labelClass,
  panel,
  useQuery,
} from "../schedule/shared"
import { relayTime, useOwnerTimeZone } from "./owner-time"
import { DemoBadge, StatusBadge } from "./relay-workspace"

interface Item extends PublicationRecord {
  failedAttempts: number
  rebuilds: number
}

interface Page {
  mode: { demo: boolean; reason: string }
  installed: boolean
  logInstalled: boolean
  items: Item[]
  hasMore: boolean
}

interface Detail {
  timeline: TimelineItem[]
}

const TONE: Record<TimelineItem["tone"], string> = {
  neutral: "",
  ok: "border-emerald-500/40",
  warning: "border-amber-500/50",
  danger: "border-destructive/50",
}

/**
 * Relay publication history (DV-007B3): every package with filters and the
 * Approval Inbox's pagination, each with its merged timeline. Read-only:
 * there is no button here that changes anything.
 */
export function RelayHistory() {
  const router = useRouter()
  const pathname = usePathname()
  const search = useSearchParams()
  const zone = useOwnerTimeZone()
  const [open, setOpen] = useState<string | null>(null)
  // The URL is the state: reload, Back and bookmarks keep the filters. An
  // invalid query string (hand-edited) falls back to no filters.
  const parsed = parseHistoryQuery(new URLSearchParams(search.toString()))
  const { filters, offset } = parsed.ok
    ? parsed
    : { filters: NO_FILTERS, offset: 0 }
  const query = historyQueryString(filters, offset)
  const result = useQuery<Page>(`/api/relay/history${query}`, 0)

  function go(next: HistoryFilters, nextOffset: number) {
    setOpen(null)
    router.push(`${pathname}${historyQueryString(next, nextOffset)}`)
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const v = new FormData(e.currentTarget)
    const get = (k: string) => String(v.get(k) ?? "")
    go(
      {
        status: get("status") as HistoryFilters["status"],
        channel: get("channel"),
        platform: get("platform") as HistoryFilters["platform"],
        from: get("from"),
        to: get("to"),
        search: get("search").trim(),
      },
      0,
    )
  }

  return (
    <div className="grid gap-4">
      <form
        key={query}
        onSubmit={submit}
        aria-label="Filter publication history"
        className={`${panel} grid gap-3 sm:grid-cols-2 lg:grid-cols-3`}
      >
        <label className={labelClass}>
          Status
          <select
            name="status"
            defaultValue={filters.status}
            className={control}
          >
            <option value="">Any status</option>
            {PUBLICATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {PUBLICATION_STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Channel
          <select
            name="channel"
            defaultValue={filters.channel}
            className={control}
          >
            <option value="">Any channel</option>
            {DEMO_CHANNELS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.displayName}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Platform
          <select
            name="platform"
            defaultValue={filters.platform}
            className={control}
          >
            <option value="">Any platform</option>
            {RELAY_PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABEL[p]}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Prepared from
          <input
            type="date"
            name="from"
            defaultValue={filters.from}
            className={control}
          />
        </label>
        <label className={labelClass}>
          Prepared until
          <input
            type="date"
            name="to"
            defaultValue={filters.to}
            className={control}
          />
        </label>
        <label className={labelClass}>
          Ticket number or product
          <input
            type="search"
            name="search"
            defaultValue={filters.search}
            maxLength={HISTORY_SEARCH_MAX}
            placeholder="AFT-0001 or a product name"
            className={control}
          />
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-3">
          <Button type="submit">Apply filters</Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => go(NO_FILTERS, 0)}
          >
            Clear filters
          </Button>
        </div>
      </form>

      {result.error ? (
        <ErrorNote text={errorText(result.error)} />
      ) : !result.data ? (
        <p role="status">Loading history…</p>
      ) : !result.data.installed ? (
        <p role="status" className="rounded-md border bg-muted/50 p-3 text-sm">
          Publishing isn&apos;t set up on this database yet. Relay&apos;s tables
          (migration 0010) aren&apos;t installed, so there is no history to
          show.
        </p>
      ) : (
        <section aria-label="Packages" className="grid gap-3">
          {!result.data.logInstalled && (
            <p className="rounded-md border bg-muted/50 p-3 text-sm">
              Failed attempts and rebuilds aren&apos;t recorded until migration
              0011 is applied; status changes are shown.
            </p>
          )}
          {result.data.items.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              No packages match these filters.
            </p>
          ) : (
            <ul className="grid gap-2">
              {result.data.items.map((p) => (
                <li key={p.id} className="rounded-lg border">
                  <button
                    type="button"
                    aria-expanded={open === p.id}
                    onClick={() => setOpen(open === p.id ? null : p.id)}
                    className="flex w-full min-w-0 flex-wrap items-center gap-2 p-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <DemoBadge />
                    <span className="min-w-0 flex-1 font-medium break-words">
                      {p.display
                        ? `${formatTicketNumber(p.display.ticketNumber)} · `
                        : ""}
                      {p.display?.productName ?? "Video"} ·{" "}
                      {PLATFORM_LABEL[p.platform]}
                    </span>
                    <StatusBadge
                      status={p.status}
                      simulationRef={p.simulationRef}
                    />
                    <span className="basis-full text-xs text-muted-foreground">
                      Prepared {relayTime(p.createdAt, zone)}
                      {p.failedAttempts
                        ? ` · ${p.failedAttempts} failed attempt${p.failedAttempts === 1 ? "" : "s"}`
                        : ""}
                      {p.rebuilds
                        ? ` · ${p.rebuilds} rebuild${p.rebuilds === 1 ? "" : "s"}`
                        : ""}
                    </span>
                  </button>
                  {open === p.id && <Timeline id={p.id} zone={zone} />}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={!offset}
              onClick={() => go(filters, offset - HISTORY_PAGE_SIZE)}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!result.data.hasMore || offset >= HISTORY_MAX_OFFSET}
              onClick={() => go(filters, offset + HISTORY_PAGE_SIZE)}
            >
              Next
            </Button>
          </div>
        </section>
      )}
    </div>
  )
}

function Timeline({ id, zone }: { id: string; zone: string | null }) {
  const detail = useQuery<Detail>(`/api/relay/publications/${id}`, 0)
  if (detail.error) return <ErrorNote text={errorText(detail.error)} />
  if (!detail.data) return <p role="status">Loading timeline…</p>
  return (
    <ol
      aria-label="Package timeline"
      className="space-y-1 border-t p-2 text-xs"
    >
      {detail.data.timeline.map((t) => (
        <li key={t.key} className={`rounded border px-2 py-1 ${TONE[t.tone]}`}>
          {t.revision !== null ? `r${t.revision} · ` : ""}
          {t.label}
          {t.detail ? ` — ${t.detail}` : ""}
          <span className="block text-muted-foreground">
            {relayTime(t.at, zone)}
            {t.shortRequestId ? ` · request ${t.shortRequestId}` : ""}
          </span>
        </li>
      ))}
    </ol>
  )
}
