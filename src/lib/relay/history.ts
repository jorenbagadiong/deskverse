/**
 * Relay history (DV-007B3): the merged per-package timeline and the history
 * list's filters. Pure and client-safe; tested in tests/relay-history.test.ts.
 */
import { DEMO_CHANNELS } from "@/lib/relay/channels"
import {
  ATTENTION_LABEL,
  PUBLICATION_STATUSES,
  RELAY_PLATFORMS,
  RETRACTED_LABEL,
  RETRACTED_SIMULATED_LABEL,
  SIMULATED_LABEL,
  type AttentionReason,
  type PublicationEvent,
  type PublicationEventKind,
  type PublicationLogEntry,
  type PublicationLogKind,
  type PublicationStatus,
  type RelayPlatform,
} from "@/lib/relay/types"

export const EVENT_LABEL: Record<PublicationEventKind, string> = {
  prepared: "Package prepared and verified",
  exported: "Exported (downloaded locally) — not published",
  simulated: SIMULATED_LABEL,
  needs_attention: "Needs Attention",
  retracted: RETRACTED_LABEL,
}

export const LOG_LABEL: Record<PublicationLogKind, string> = {
  simulation_failed: "Simulated posting FAILED — the package stays exported",
  package_rebuilt: "Package files rebuilt — byte-identical to the original",
  package_rebuild_failed:
    "Package rebuild FAILED — the files can't be reproduced",
}

export type TimelineTone = "neutral" | "ok" | "warning" | "danger"

export interface TimelineItem {
  /** Stable React key: `event:<id>` or `log:<id>`. */
  key: string
  source: "event" | "log"
  kind: PublicationEventKind | PublicationLogKind
  label: string
  /** ISO time. */
  at: string
  /** Status revision (events only). */
  revision: number | null
  requestId: string | null
  /** First eight characters of the request ID. */
  shortRequestId: string | null
  /** The reason or message, in plain text. */
  detail: string | null
  tone: TimelineTone
}

export const shortId = (id: string | null) => (id ? id.slice(0, 8) : null)

export function eventItem(e: PublicationEvent): TimelineItem {
  let label = EVENT_LABEL[e.kind]
  let detail: string | null = null
  let tone: TimelineTone = "neutral"
  if (e.kind === "needs_attention") {
    tone = "danger"
    detail = e.reason
      ? (ATTENTION_LABEL[e.reason as AttentionReason] ?? e.reason)
      : null
  } else if (e.kind === "retracted") {
    tone = "warning"
    detail = e.reason
    // A retracted simulation keeps its DEMO-SIM reference on the package.
    if (e.details.from === "simulated") label = RETRACTED_SIMULATED_LABEL
  } else if (e.kind === "simulated") {
    tone = "ok"
    detail =
      [
        e.simulationRef,
        typeof e.details.notes === "string"
          ? `notes: “${e.details.notes}”`
          : null,
      ]
        .filter(Boolean)
        .join(" — ") || null
  }
  return {
    key: `event:${e.id}`,
    source: "event",
    kind: e.kind,
    label,
    at: e.createdAt,
    revision: e.revision,
    requestId: e.requestId,
    shortRequestId: shortId(e.requestId),
    detail,
    tone,
  }
}

export function logItem(l: PublicationLogEntry): TimelineItem {
  return {
    key: `log:${l.id}`,
    source: "log",
    kind: l.kind,
    label: LOG_LABEL[l.kind],
    at: l.createdAt,
    revision: null,
    requestId: l.requestId,
    shortRequestId: shortId(l.requestId),
    detail: l.message,
    tone: l.kind === "package_rebuilt" ? "ok" : "danger",
  }
}

/**
 * One timeline from status events and log entries, newest first. Equal
 * times keep a fixed order (the higher revision, then the later log row),
 * so the same rows always render the same way.
 */
export function mergeTimeline(
  events: readonly PublicationEvent[],
  log: readonly PublicationLogEntry[],
): TimelineItem[] {
  const items = [...events.map(eventItem), ...log.map(logItem)]
  return items.sort((a, b) => {
    const t = Date.parse(b.at) - Date.parse(a.at)
    if (t !== 0) return t
    if (a.source !== b.source) return a.source === "event" ? -1 : 1
    if (a.revision !== null && b.revision !== null && a.revision !== b.revision)
      return b.revision - a.revision
    return b.key < a.key ? 1 : b.key > a.key ? -1 : 0
  })
}

// ── History list filters ──────────────────────────────────────────────────

export const HISTORY_PAGE_SIZE = 20
export const HISTORY_MAX_OFFSET = 10_000
export const HISTORY_SEARCH_MAX = 120

export interface HistoryFilters {
  status: PublicationStatus | ""
  channel: string
  platform: RelayPlatform | ""
  /** Inclusive UTC dates (YYYY-MM-DD) of when the package was prepared. */
  from: string
  to: string
  search: string
}

export const NO_FILTERS: HistoryFilters = {
  status: "",
  channel: "",
  platform: "",
  from: "",
  to: "",
  search: "",
}

const FILTER_KEYS = [
  "status",
  "channel",
  "platform",
  "from",
  "to",
  "search",
  "offset",
] as const
export const HISTORY_QUERY_KEYS: readonly string[] = FILTER_KEYS

function realDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value)
}

/** The URL query string ("" or "?status=…") for a set of filters and a page. */
export function historyQueryString(
  filters: HistoryFilters,
  offset: number,
): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(filters)) if (v) q.set(k, v)
  if (offset) q.set("offset", String(offset))
  const text = q.toString()
  return text ? `?${text}` : ""
}

/** Validates the history list's query string. Unknown or repeated keys fail. */
export function parseHistoryQuery(
  params: URLSearchParams,
):
  | { ok: true; filters: HistoryFilters; offset: number }
  | { ok: false; problem: string } {
  for (const key of params.keys())
    if (!HISTORY_QUERY_KEYS.includes(key) || params.getAll(key).length !== 1)
      return { ok: false, problem: "Unexpected or repeated query parameter." }
  const get = (key: string) => params.get(key) ?? ""
  const status = get("status")
  if (status && !(PUBLICATION_STATUSES as readonly string[]).includes(status))
    return { ok: false, problem: "Choose a valid status." }
  const channel = get("channel")
  if (channel && !DEMO_CHANNELS.some((c) => c.id === channel))
    return { ok: false, problem: "Choose a valid channel." }
  const platform = get("platform")
  if (platform && !(RELAY_PLATFORMS as readonly string[]).includes(platform))
    return { ok: false, problem: "Choose a valid platform." }
  const from = get("from")
  const to = get("to")
  if ((from && !realDate(from)) || (to && !realDate(to)))
    return { ok: false, problem: "Dates must look like 2026-12-31." }
  if (from && to && from > to)
    return { ok: false, problem: "The start date is after the end date." }
  const search = get("search").trim()
  if (
    [...search].length > HISTORY_SEARCH_MAX ||
    search.includes("\0") ||
    /[\u0000-\u0008\u000b-\u001f\u007f]/.test(search)
  )
    return { ok: false, problem: "Search for at most 120 plain characters." }
  const rawOffset = get("offset") || "0"
  if (!/^\d{1,5}$/.test(rawOffset) || Number(rawOffset) > HISTORY_MAX_OFFSET)
    return { ok: false, problem: "Choose an offset from 0 to 10000." }
  return {
    ok: true,
    filters: {
      status: status as HistoryFilters["status"],
      channel,
      platform: platform as HistoryFilters["platform"],
      from,
      to,
      search,
    },
    offset: Number(rawOffset),
  }
}
