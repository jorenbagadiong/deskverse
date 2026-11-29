"use client"

import { useRef, useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import {
  formatTicketNumber,
  PLATFORM_LABEL,
  TICKET_PLATFORMS,
  type TicketPlatform,
} from "@/lib/tickets/types"
import type { TempoSettings } from "@/lib/tempo/types"
import { blockers, errorText, formatInZone, RequestIds } from "@/lib/tempo/ui"
import type {
  approvalEligibility,
  listApprovals,
} from "@/server/approvals/store"
import type { previewSchedule } from "@/server/tempo/store"

import { ScheduleForm, type Target } from "./schedule-form"
import {
  api,
  Confirm,
  control,
  ErrorNote,
  labelClass,
  useQuery,
} from "./shared"

type Live = Awaited<ReturnType<typeof approvalEligibility>>
type Page = Awaited<ReturnType<typeof listApprovals>>
type Preview = Awaited<ReturnType<typeof previewSchedule>>
type Checked =
  | { target: Target; decisionId: string }
  | { blocked: { label: string; detail: string }[] }
type BulkResult = {
  deliverableId: string
  ok: boolean
  status?: number
  code?: string
  message?: string
  replayed?: boolean
}

/**
 * Approved videos that may be scheduled. A candidate becomes actionable only
 * after the live server check (`GET /api/approvals/:id`, which rehashes the
 * MP4) passes; the list's decision column alone is never permission.
 */
export function Candidates({
  settings,
  refresh,
  onScheduled,
}: {
  settings: TempoSettings
  refresh: number
  onScheduled: (message: string) => void
}) {
  const [filters, setFilters] = useState({ search: "", platform: "" })
  const [offset, setOffset] = useState(0)
  const query = new URLSearchParams({
    status: "approved",
    ...filters,
    offset: String(offset),
  })
  const list = useQuery<Page>(`/api/approvals?${query}`, refresh)
  const [checked, setChecked] = useState<Record<string, Checked>>({})
  const [checking, setChecking] = useState("")
  const [composing, setComposing] = useState<{
    target: Target
    decisionId: string
  } | null>(null)
  const [bulk, setBulk] = useState<
    Record<string, { target: Target; decisionId: string }>
  >({})
  const [plan, setPlan] = useState<Record<
    string,
    Preview["suggestions"][number] | null
  > | null>(null)
  const [results, setResults] = useState<
    (BulkResult & { name: string })[] | null
  >(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const bulkIds = useRef<Record<string, RequestIds>>({})

  async function check(id: string) {
    setChecking(id)
    setError("")
    try {
      const live = await api<Live>(`/api/approvals/${id}`)
      const blocked = blockers(live)
      setChecked((c) => ({
        ...c,
        [id]: blocked.length
          ? { blocked }
          : {
              decisionId: live.decision!.id,
              target: {
                deliverableId: id,
                ticketId: live.candidate.ticketId,
                productId: live.candidate.productId,
                platform: live.candidate.snapshot.ticket
                  .platform as TicketPlatform,
                name: live.candidate.snapshot.product.name || "Product",
              },
            },
      }))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setChecking("")
    }
  }

  function filter(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const v = new FormData(e.currentTarget)
    setFilters({
      search: String(v.get("search")),
      platform: String(v.get("platform")),
    })
    setOffset(0)
  }

  /** Advisory: one suggestion per item, spreading items over distinct open days. */
  async function planBulk() {
    setError("")
    setResults(null)
    const taken = new Map<string, number>()
    const next: Record<string, Preview["suggestions"][number] | null> = {}
    try {
      for (const [id, item] of Object.entries(bulk)) {
        const p = await api<Preview>("/api/schedule/preview", {
          body: {
            deliverableId: id,
            ticketId: item.target.ticketId,
            productId: item.target.productId,
            count: 20,
          },
        })
        const pick = p.suggestions.find(
          (s) => (taken.get(s.quotaDate) ?? 0) < s.remainingForDay,
        )
        if (pick)
          taken.set(pick.quotaDate, (taken.get(pick.quotaDate) ?? 0) + 1)
        next[id] = pick ?? null
      }
      setPlan(next)
    } catch (err) {
      setError(errorText(err))
    }
  }

  async function submitBulk() {
    if (!plan) return
    setBusy(true)
    setError("")
    const items = Object.entries(plan)
      .filter(([, s]) => s)
      .map(([id, s]) => {
        const { target, decisionId } = bulk[id]
        const body = {
          ticketId: target.ticketId,
          productId: target.productId,
          deliverableId: id,
          expectedDecisionId: decisionId,
          platform: target.platform,
          localDate: s!.quotaDate,
          localTime: s!.ownerLocalTime,
          timeZone: settings.ownerTimeZone,
        }
        bulkIds.current[id] ??= new RequestIds()
        return { ...body, requestId: bulkIds.current[id].for(body) }
      })
    try {
      const { results } = await api<{ results: BulkResult[] }>(
        "/api/schedule/bulk",
        { body: { items } },
      )
      for (const r of results) bulkIds.current[r.deliverableId]?.settle()
      // Names are captured now: scheduled items leave the selection below.
      setResults(results.map((r) => ({ ...r, name: names(r.deliverableId) })))
      const ok = results.filter((r) => r.ok).length
      onScheduled(
        ok === results.length
          ? `All ${ok} videos scheduled.`
          : `${ok} of ${results.length} videos scheduled; ${results.length - ok} need attention.`,
      )
      setBulk((b) =>
        Object.fromEntries(
          Object.entries(b).filter(
            ([id]) => !results.some((r) => r.ok && r.deliverableId === id),
          ),
        ),
      )
      setPlan(null)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const names = (id: string) =>
    bulk[id]?.target.name ??
    list.data?.items.find((i) => i.id === id)?.product_name ??
    id
  const count = Object.keys(bulk).length
  return (
    <section aria-labelledby="candidates-title" className="space-y-4">
      <h2 id="candidates-title" className="text-title">
        Approved videos
      </h2>
      <form
        onSubmit={filter}
        className="grid gap-2 sm:grid-cols-[1fr_auto_auto]"
      >
        <label className={labelClass}>
          Ticket or product
          <input
            name="search"
            className={control}
            defaultValue={filters.search}
          />
        </label>
        <label className={labelClass}>
          Platform
          <select
            name="platform"
            className={control}
            defaultValue={filters.platform}
          >
            <option value="">All</option>
            {TICKET_PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABEL[p]}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-end">
          <Button type="submit" variant="outline">
            Search
          </Button>
        </div>
      </form>
      {list.error && <ErrorNote text={errorText(list.error)} />}
      {!list.data && !list.error && (
        <p role="status">Loading approved videos…</p>
      )}
      {list.data && list.data.items.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No approved videos match. Approve videos in the Approval Inbox first;
          Tempo never approves anything.
        </p>
      )}
      <ul className="space-y-2">
        {list.data?.items.map((item) => {
          const c = checked[item.id]
          return (
            <li
              key={item.id}
              className="space-y-2 rounded-md border p-2 text-sm"
            >
              <p className="font-medium">
                {item.product_name || "Product"} · Pixel v
                {item.deliverable_version}
              </p>
              <p className="text-xs text-muted-foreground">
                {formatTicketNumber(item.ticket_number)} ·{" "}
                {PLATFORM_LABEL[item.platform as TicketPlatform] ??
                  item.platform}
                {item.historical && " · Historical (replaced or archived)"}
              </p>
              {!c && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={checking === item.id}
                  onClick={() => check(item.id)}
                >
                  {checking === item.id ? "Checking…" : "Check eligibility"}
                </Button>
              )}
              {c && "blocked" in c && (
                <div>
                  <p className="font-medium text-destructive">
                    Not schedulable now
                  </p>
                  <ul className="list-disc pl-5">
                    {c.blocked.map((b) => (
                      <li key={b.label}>
                        {b.label}.{" "}
                        <span className="text-muted-foreground">
                          {b.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {c && "target" in c && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-emerald-700 dark:text-emerald-300">
                    Eligible now (verified by the server)
                  </span>
                  <Button size="sm" onClick={() => setComposing(c)}>
                    Schedule…
                  </Button>
                  <label className="flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={Boolean(bulk[item.id])}
                      disabled={!bulk[item.id] && count >= 10}
                      onChange={(e) => {
                        setPlan(null)
                        setBulk((b) => {
                          const next = { ...b }
                          if (e.target.checked) next[item.id] = c
                          else delete next[item.id]
                          return next
                        })
                      }}
                    />
                    Add to bulk ({count}/10)
                  </label>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <div className="flex gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - 20))}
        >
          Previous
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!list.data?.hasMore}
          onClick={() => setOffset(offset + 20)}
        >
          Next
        </Button>
      </div>
      {error && <ErrorNote text={error} />}

      {composing && (
        <div className="rounded-xl border p-3">
          <ScheduleForm
            mode="create"
            target={composing.target}
            decisionId={composing.decisionId}
            settings={settings}
            onClose={() => setComposing(null)}
            onDone={(_, message) => {
              setChecked((c) => {
                const next = { ...c }
                delete next[composing.target.deliverableId]
                return next
              })
              setComposing(null)
              onScheduled(message)
            }}
          />
        </div>
      )}

      {count > 0 && (
        <section
          aria-label="Bulk scheduling"
          className="space-y-2 rounded-xl border p-3 text-sm"
        >
          <h3 className="font-medium">Bulk scheduling ({count} selected)</h3>
          <p className="text-xs text-muted-foreground">
            Each video is checked and scheduled independently: some may succeed
            while others are refused.
          </p>
          <Button variant="outline" size="sm" onClick={planBulk}>
            Suggest slots
          </Button>
          {plan && (
            <>
              <ul className="space-y-1">
                {Object.entries(plan).map(([id, s]) => (
                  <li key={id}>
                    {names(id)}:{" "}
                    {s
                      ? `${formatInZone(s.scheduledAt, settings.ownerTimeZone)} (${settings.ownerTimeZone})`
                      : "no open slot in the next 60 days"}
                  </li>
                ))}
              </ul>
              <Confirm
                trigger={busy ? "Scheduling…" : "Schedule these…"}
                title="Schedule the selected videos?"
                confirmLabel="Confirm bulk scheduling"
                disabled={busy || !Object.values(plan).some(Boolean)}
                onConfirm={submitBulk}
                description={
                  <p>
                    Each proposed slot is rechecked on the server. Videos that
                    no longer fit are reported individually; nothing is
                    published.
                  </p>
                }
              />
            </>
          )}
        </section>
      )}
      {results && (
        <section
          aria-label="Bulk results"
          className="space-y-1 rounded-xl border p-3 text-sm"
        >
          <h3 className="font-medium">
            {results.every((r) => r.ok)
              ? `All ${results.length} scheduled`
              : `${results.filter((r) => r.ok).length} of ${results.length} scheduled — the rest need attention`}
          </h3>
          <ul>
            {results.map((r) => (
              <li key={r.deliverableId}>
                {r.name}:{" "}
                {r.ok
                  ? r.replayed
                    ? "already scheduled by this request"
                    : "scheduled"
                  : `not scheduled — ${r.message}`}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  )
}
