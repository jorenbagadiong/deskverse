"use client"

import { useId, useState } from "react"

import { Button } from "@/components/ui/button"
import { PLATFORM_LABEL, TICKET_PLATFORMS } from "@/lib/tickets/types"
import { isValidTimeZone } from "@/lib/tempo/time"
import {
  DEFAULT_DAILY_LIMIT,
  type PublishingWindow,
  type TempoSettings,
} from "@/lib/tempo/types"
import { ApiError, errorText } from "@/lib/tempo/ui"

import { api, control, ErrorNote, labelClass } from "./shared"

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

/**
 * Owner preferences. A save that conflicts with existing schedules is shown
 * first (server-computed), and only an explicit acknowledgement lets the
 * server mark those schedules Needs Attention, with history.
 */
export function Preferences({
  settings,
  onSaved,
  describe,
}: {
  settings: TempoSettings | null
  onSaved: (message: string) => void
  describe: (scheduleId: string) => string
}) {
  const id = useId()
  const [zone, setZone] = useState(settings?.ownerTimeZone ?? "")
  const [limit, setLimit] = useState(
    settings?.dailyLimit ?? DEFAULT_DAILY_LIMIT,
  )
  const [platformLimits, setPlatformLimits] = useState<Record<string, string>>(
    Object.fromEntries(
      Object.entries(settings?.platformLimits ?? {}).map(([k, v]) => [
        k,
        String(v),
      ]),
    ),
  )
  const [windows, setWindows] = useState<PublishingWindow[]>(
    settings?.windows ?? [],
  )
  const [conflicts, setConflicts] = useState<ApiError["issues"] | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)

  const body = {
    expectedVersion: settings?.version ?? null,
    ownerTimeZone: zone,
    dailyLimit: limit,
    platformLimits: Object.fromEntries(
      Object.entries(platformLimits)
        .filter(([, v]) => v.trim())
        .map(([k, v]) => [k, Number(v)]),
    ),
    windows,
  }

  async function save(acknowledge: boolean) {
    setBusy(true)
    setError("")
    try {
      const result = await api<{ invalidated: string[] }>(
        "/api/schedule/preferences",
        {
          method: "PUT",
          body: {
            ...body,
            ...(acknowledge ? { acknowledgeConflicts: true } : {}),
          },
        },
      )
      setConflicts(null)
      setAcknowledged(false)
      onSaved(
        result.invalidated.length
          ? `Preferences saved. ${result.invalidated.length} schedule(s) now need attention.`
          : "Preferences saved.",
      )
    } catch (err) {
      if (err instanceof ApiError && err.code === "preference-conflicts")
        setConflicts(err.issues)
      else setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const setWindow = (i: number, patch: Partial<PublishingWindow>) =>
    setWindows((w) => w.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-4">
      <h2 id={`${id}-title`} className="text-title">
        Scheduling preferences
      </h2>
      {!settings && (
        <p className="text-sm">
          Choose the owner time zone to start. By default Tempo allows{" "}
          <strong>one video per day across all platforms</strong>, counted in
          that zone.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>
          Owner time zone (IANA)
          <input
            className={control}
            list={`${id}-zones`}
            value={zone}
            placeholder="Asia/Manila"
            aria-invalid={zone !== "" && !isValidTimeZone(zone)}
            onChange={(e) => setZone(e.target.value)}
          />
          <datalist id={`${id}-zones`}>
            {[...Intl.supportedValuesOf("timeZone"), "UTC"].map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
          <span className="text-xs text-muted-foreground">
            Daily limits and windows use this zone. It can&apos;t change while
            schedules are active.
          </span>
        </label>
        <label className={labelClass}>
          Daily limit (all platforms)
          <input
            type="number"
            min={1}
            max={10}
            className={control}
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
          />
        </label>
      </div>
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="text-sm font-medium">
          Per-platform limits (optional, within the daily limit)
        </legend>
        {TICKET_PLATFORMS.map((p) => (
          <label key={p} className={labelClass}>
            {PLATFORM_LABEL[p]}
            <input
              type="number"
              min={1}
              max={limit}
              className={control}
              placeholder="No extra limit"
              value={platformLimits[p] ?? ""}
              onChange={(e) =>
                setPlatformLimits((l) => ({ ...l, [p]: e.target.value }))
              }
            />
          </label>
        ))}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">
          Publishing windows (none means any time)
        </legend>
        {windows.map((w, i) => (
          <div key={i} className="space-y-2 rounded-md border p-2">
            <div
              role="group"
              aria-label={`Window ${i + 1} days`}
              className="flex flex-wrap gap-2 text-sm"
            >
              {DAYS.map((d, day) => (
                <label key={d} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={w.days.includes(day)}
                    onChange={(e) =>
                      setWindow(i, {
                        days: e.target.checked
                          ? [...w.days, day].sort()
                          : w.days.filter((x) => x !== day),
                      })
                    }
                  />
                  {d}
                </label>
              ))}
            </div>
            <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
              <label className={labelClass}>
                From
                <input
                  type="time"
                  step={60}
                  className={control}
                  value={w.start}
                  onChange={(e) => setWindow(i, { start: e.target.value })}
                />
              </label>
              <label className={labelClass}>
                Until (not included)
                <input
                  type="time"
                  step={60}
                  className={control}
                  value={w.end === "24:00" ? "" : w.end}
                  onChange={(e) =>
                    setWindow(i, { end: e.target.value || "24:00" })
                  }
                />
              </label>
              <div className="flex items-end">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setWindows((x) => x.filter((_, j) => j !== i))}
                >
                  Remove
                </Button>
              </div>
            </div>
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          disabled={windows.length >= 14}
          onClick={() =>
            setWindows((x) => [
              ...x,
              { days: [1, 2, 3, 4, 5], start: "18:00", end: "21:00" },
            ])
          }
        >
          Add window
        </Button>
      </fieldset>
      {error && <ErrorNote text={error} />}
      {conflicts && (
        <div
          role="alert"
          className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
        >
          <p className="font-medium">
            These scheduled videos no longer fit the new preferences:
          </p>
          <ul className="list-disc pl-5">
            {conflicts.map((c) => {
              const scheduleId = c.path.replace(/^schedules\./, "")
              const [problem, , day] = c.message.split(" ")
              return (
                <li key={c.path}>
                  {describe(scheduleId)} —{" "}
                  {problem === "outside_windows"
                    ? "outside the new windows"
                    : problem === "over_daily_limit"
                      ? "over the new daily limit"
                      : "over the new platform limit"}{" "}
                  ({day})
                </li>
              )
            })}
          </ul>
          <p>
            Saving marks each of them <strong>Needs Attention</strong>. They
            stay in history and won&apos;t become actionable again until you
            reconfirm them at a time that fits, or cancel them.
          </p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            I understand and want to mark these {conflicts.length} schedule(s)
            Needs Attention.
          </label>
          <div className="flex gap-2">
            <Button
              variant="destructive"
              disabled={!acknowledged || busy}
              onClick={() => save(true)}
            >
              Save and mark {conflicts.length} Needs Attention
            </Button>
            <Button variant="ghost" onClick={() => setConflicts(null)}>
              Keep editing
            </Button>
          </div>
        </div>
      )}
      {!conflicts && (
        <Button
          disabled={busy || !isValidTimeZone(zone)}
          onClick={() => save(false)}
        >
          {busy ? "Saving…" : "Save preferences"}
        </Button>
      )}
    </section>
  )
}
