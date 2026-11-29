"use client"

import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { localDateOf } from "@/lib/tempo/time"
import type { ScheduleRecord, TempoSettings } from "@/lib/tempo/types"
import {
  errorText,
  monthGrid,
  monthLabel,
  monthRange,
  shiftMonth,
} from "@/lib/tempo/ui"

import { Candidates } from "./candidates"
import { Preferences } from "./preferences"
import { ScheduleDetail } from "./schedule-detail"
import {
  api,
  ErrorNote,
  panel,
  ScheduleButton,
  scheduleName,
  useQuery,
} from "./shared"

type List = { items: ScheduleRecord[]; hasMore: boolean }

/** Every page of a schedule list (the API pages by 50). */
function useAll(query: string | null, refresh: number) {
  const [state, setState] = useState<{
    query: string | null
    items?: ScheduleRecord[]
    error?: unknown
  }>({ query: null })
  useEffect(() => {
    if (!query) return
    const controller = new AbortController()
    ;(async () => {
      const items: ScheduleRecord[] = []
      for (let offset = 0; offset <= 10_000; offset += 50) {
        const page = await api<List>(
          `/api/schedule?${query}&offset=${offset}`,
          { signal: controller.signal },
        )
        items.push(...page.items)
        if (!page.hasMore) break
      }
      return items
    })().then(
      (items) => setState({ query, items }),
      (error) => {
        if (!controller.signal.aborted) setState({ query, error })
      },
    )
    return () => controller.abort()
  }, [query, refresh])
  return state.query === query
    ? state
    : { query, items: undefined, error: undefined }
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

/**
 * The Tempo scheduling workspace (DV-007A Phase C). All eligibility,
 * capacity and state decisions come from the server; the browser only
 * displays them. Nothing here publishes: a due video is Due — Awaiting Relay.
 */
export function TempoScheduler() {
  const [refresh, setRefresh] = useState(0)
  const [announcement, setAnnouncement] = useState("")
  const [selected, setSelected] = useState<string | null>(null)
  const [view, setView] = useState<"calendar" | "agenda">("calendar")
  const [month, setMonth] = useState<string | null>(null)
  const [showPreferences, setShowPreferences] = useState(false)
  const prefs = useQuery<{ settings: TempoSettings | null }>(
    "/api/schedule/preferences",
    refresh,
  )
  const settings = prefs.data?.settings ?? null
  const unconfigured = prefs.data !== undefined && prefs.data.settings === null
  const shownMonth = month
  const range = shownMonth ? monthRange(shownMonth) : null
  const monthQuery = range ? `from=${range.from}&to=${range.to}` : null
  const monthItems = useAll(settings ? monthQuery : null, refresh)
  const attention = useAll(settings ? "state=needs_attention" : null, refresh)
  const due = useAll(settings ? "state=due" : null, refresh)
  const upcoming = useAll(settings ? "state=scheduled" : null, refresh)

  // The initial month is the owner's current month, chosen in the browser
  // after the preferences load (display only; never part of prerendering).
  const ownerZone = settings?.ownerTimeZone
  useEffect(() => {
    if (!ownerZone) return
    queueMicrotask(() =>
      setMonth((m) => m ?? localDateOf(Date.now(), ownerZone).slice(0, 7)),
    )
  }, [ownerZone])
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 639px)")
    if (narrow.matches) queueMicrotask(() => setView("agenda"))
  }, [])

  function changed(message: string) {
    setAnnouncement(message)
    setRefresh((r) => r + 1)
  }
  const known = new Map(
    [
      ...(monthItems.items ?? []),
      ...(attention.items ?? []),
      ...(due.items ?? []),
      ...(upcoming.items ?? []),
    ].map((s) => [s.id, s]),
  )
  const describe = (id: string) => {
    const s = known.get(id)
    return s
      ? `${scheduleName(s)} (${s.quotaDate} ${s.localTime})`
      : `Schedule ${id.slice(0, 8)}`
  }

  if (prefs.error && !unconfigured)
    return <ErrorNote text={errorText(prefs.error)} />
  if (!prefs.data && !unconfigured) return <p role="status">Loading Tempo…</p>

  return (
    <div className="grid gap-6">
      <p
        id="tempo-announcer"
        aria-live="polite"
        role="status"
        className="sr-only"
      >
        {announcement}
      </p>
      {announcement && (
        <p
          className="rounded-md border bg-muted/50 p-2 text-sm"
          aria-hidden="true"
        >
          {announcement}
        </p>
      )}

      {(unconfigured || showPreferences) && (
        <div className={panel}>
          <Preferences
            key={settings?.version ?? 0}
            settings={settings}
            describe={describe}
            onSaved={(message) => {
              setShowPreferences(false)
              changed(message)
            }}
          />
        </div>
      )}
      {settings && shownMonth && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <p>
              Owner time zone <strong>{settings.ownerTimeZone}</strong> ·{" "}
              {settings.dailyLimit} video
              {settings.dailyLimit === 1 ? "" : "s"} per day across all
              platforms
              {settings.windows.length
                ? ` · ${settings.windows.length} publishing window(s)`
                : " · any time of day"}
            </p>
            <Button
              variant="outline"
              aria-expanded={showPreferences}
              onClick={() => setShowPreferences((v) => !v)}
            >
              {showPreferences ? "Hide preferences" : "Edit preferences"}
            </Button>
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
            <div className="grid min-w-0 gap-6">
              <section aria-labelledby="calendar-title" className={panel}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="calendar-title" className="text-title">
                    {monthLabel(shownMonth!)}
                  </h2>
                  <div className="flex flex-wrap gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setMonth(shiftMonth(shownMonth!, -1))}
                    >
                      Previous month
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setMonth(shiftMonth(shownMonth!, 1))}
                    >
                      Next month
                    </Button>
                    <div role="group" aria-label="View" className="flex gap-1">
                      {(["calendar", "agenda"] as const).map((v) => (
                        <Button
                          key={v}
                          size="sm"
                          variant={view === v ? "secondary" : "ghost"}
                          aria-pressed={view === v}
                          onClick={() => setView(v)}
                        >
                          {v === "calendar" ? "Calendar" : "Agenda"}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Days are owner days in {settings.ownerTimeZone}. States are as
                  stored; use Verify in a schedule for a live check.
                </p>
                {monthItems.error ? (
                  <ErrorNote text={errorText(monthItems.error)} />
                ) : !monthItems.items ? (
                  <p role="status">Loading schedules…</p>
                ) : view === "calendar" ? (
                  <table className="w-full table-fixed border-collapse text-xs">
                    <caption className="sr-only">
                      Schedules in {monthLabel(shownMonth!)}
                    </caption>
                    <thead>
                      <tr>
                        {WEEKDAYS.map((d) => (
                          <th
                            key={d}
                            scope="col"
                            className="p-1 text-left font-medium text-muted-foreground"
                          >
                            {d}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {monthGrid(shownMonth!).map((week) => (
                        <tr key={week[0].date}>
                          {week.map((day) => {
                            const items = monthItems.items!.filter(
                              (s) => s.quotaDate === day.date,
                            )
                            return (
                              <td
                                key={day.date}
                                className={`h-20 border p-1 align-top ${day.inMonth ? "" : "bg-muted/40 text-muted-foreground"}`}
                              >
                                <span className="block text-[0.7rem]">
                                  {Number(day.date.slice(8))}
                                </span>
                                <div className="space-y-1">
                                  {items.map((s) => (
                                    <ScheduleButton
                                      key={s.id}
                                      schedule={s}
                                      compact
                                      onOpen={setSelected}
                                    />
                                  ))}
                                </div>
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : monthItems.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nothing scheduled in {monthLabel(shownMonth!)}.
                  </p>
                ) : (
                  <ol aria-label="Agenda" className="space-y-1">
                    {monthItems.items.map((s) => (
                      <li key={s.id}>
                        <ScheduleButton schedule={s} onOpen={setSelected} />
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              <Queue
                title="Needs Attention"
                empty="No schedules need attention."
                hint="Invalidated schedules stay blocked until you reconfirm or cancel them."
                state={attention}
                onOpen={setSelected}
              />
              <Queue
                title="Due — Awaiting Relay"
                empty="No schedule has reached its time."
                hint="Time reached only. Verify a schedule to check its current approval and MP4; nothing is published."
                state={due}
                onOpen={setSelected}
              />
              <Queue
                title="Upcoming"
                empty="No upcoming schedules."
                hint="Scheduled — Not Published."
                state={upcoming}
                onOpen={setSelected}
              />
            </div>

            <div className="grid min-w-0 content-start gap-6">
              {selected && (
                <div className={panel}>
                  <ScheduleDetail
                    id={selected}
                    settings={settings}
                    refresh={refresh}
                    onChanged={changed}
                    onClose={() => setSelected(null)}
                  />
                </div>
              )}
              <div className={panel}>
                <Candidates
                  settings={settings}
                  refresh={refresh}
                  onScheduled={changed}
                />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function Queue({
  title,
  empty,
  hint,
  state,
  onOpen,
}: {
  title: string
  empty: string
  hint: string
  state: { items?: ScheduleRecord[]; error?: unknown }
  onOpen: (id: string) => void
}) {
  return (
    <section aria-label={title} className={panel}>
      <h2 className="text-title">
        {title}
        {state.items ? ` (${state.items.length})` : ""}
      </h2>
      <p className="text-xs text-muted-foreground">{hint}</p>
      {state.error ? (
        <ErrorNote text={errorText(state.error)} />
      ) : !state.items ? (
        <p role="status">Loading…</p>
      ) : state.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="space-y-1">
          {state.items.map((s) => (
            <li key={s.id}>
              <ScheduleButton schedule={s} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
