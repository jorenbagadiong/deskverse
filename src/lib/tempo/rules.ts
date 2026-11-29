/**
 * Tempo scheduling rules (DV-007A Phase A). Pure and client-safe, so the
 * browser can explain a refusal the server will make; the server is still
 * the only authority.
 */

import { TICKET_PLATFORMS, type TicketPlatform } from "@/lib/tickets/types"
import {
  DEFAULT_DAILY_LIMIT,
  TEMPO_LIMITS,
  type LocalTimeInput,
  type PublishingWindow,
  type ScheduleState,
  type ScheduleStatus,
  type TempoSettings,
} from "@/lib/tempo/types"
import {
  isValidTimeZone,
  localClock,
  localDateOf,
  parseLocalTime,
  resolveLocalTime,
} from "@/lib/tempo/time"

export type RuleResult<T> =
  { ok: true; value: T } | { ok: false; message: string }

const fail = (message: string) => ({ ok: false, message }) as const

function minutesOf(value: string) {
  if (value === "24:00") return 24 * 60
  const t = parseLocalTime(value)
  return t ? t.hour * 60 + t.minute : null
}

export function parseWindows(value: unknown): RuleResult<PublishingWindow[]> {
  if (!Array.isArray(value) || value.length > TEMPO_LIMITS.maxWindows)
    return fail(`Add at most ${TEMPO_LIMITS.maxWindows} publishing windows.`)
  const windows: PublishingWindow[] = []
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      return fail("Each publishing window needs days, start and end.")
    const { days, start, end, ...extra } = item as Record<string, unknown>
    const from = typeof start === "string" ? minutesOf(start) : null
    const to = typeof end === "string" ? minutesOf(end) : null
    if (
      Object.keys(extra).length ||
      !Array.isArray(days) ||
      days.length < 1 ||
      days.length > 7 ||
      new Set(days).size !== days.length ||
      days.some((d) => !Number.isInteger(d) || d < 0 || d > 6) ||
      from === null ||
      to === null ||
      start === "24:00" ||
      from >= to
    )
      return fail(
        'Use windows like { days: [1,2,3,4,5], start: "18:00", end: "21:00" } (0 = Sunday; end after start; split overnight windows in two).',
      )
    windows.push({
      days: [...(days as number[])].sort((a, b) => a - b),
      start: start as string,
      end: end as string,
    })
  }
  return { ok: true, value: windows }
}

export interface SettingsInput {
  ownerTimeZone: string
  dailyLimit: number
  platformLimits: Partial<Record<TicketPlatform, number>>
  windows: PublishingWindow[]
}

export function parseSettings(value: unknown): RuleResult<SettingsInput> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail("Send Tempo settings as an object.")
  const {
    ownerTimeZone,
    dailyLimit = DEFAULT_DAILY_LIMIT,
    platformLimits = {},
    windows = [],
    ...extra
  } = value as Record<string, unknown>
  if (Object.keys(extra).length) return fail("Unexpected settings fields.")
  if (!isValidTimeZone(ownerTimeZone))
    return fail("Choose a valid IANA owner time zone, such as Asia/Manila.")
  if (
    !Number.isInteger(dailyLimit) ||
    (dailyLimit as number) < 1 ||
    (dailyLimit as number) > TEMPO_LIMITS.maxDailyLimit
  )
    return fail(
      `The daily limit must be between 1 and ${TEMPO_LIMITS.maxDailyLimit}.`,
    )
  if (
    !platformLimits ||
    typeof platformLimits !== "object" ||
    Array.isArray(platformLimits)
  )
    return fail("Platform limits must be an object.")
  const limits: Partial<Record<TicketPlatform, number>> = {}
  for (const [platform, limit] of Object.entries(platformLimits)) {
    if (
      !TICKET_PLATFORMS.includes(platform as TicketPlatform) ||
      !Number.isInteger(limit) ||
      (limit as number) < 1 ||
      (limit as number) > (dailyLimit as number)
    )
      return fail(
        "Each platform limit needs a known platform and a value from 1 to the daily limit.",
      )
    limits[platform as TicketPlatform] = limit as number
  }
  const parsed = parseWindows(windows)
  if (!parsed.ok) return parsed
  return {
    ok: true,
    value: {
      ownerTimeZone: ownerTimeZone as string,
      dailyLimit: dailyLimit as number,
      platformLimits: limits,
      windows: parsed.value,
    },
  }
}

/** True when the instant falls inside a window (owner zone); no windows means always. */
export function insideWindows(
  instant: number,
  ownerTimeZone: string,
  windows: readonly PublishingWindow[],
) {
  if (windows.length === 0) return true
  const { weekday, minutes } = localClock(instant, ownerTimeZone)
  return windows.some(
    (w) =>
      w.days.includes(weekday) &&
      minutes >= minutesOf(w.start)! &&
      minutes < minutesOf(w.end)!,
  )
}

export interface ResolvedTime {
  instant: number
  offsetMinutes: number
  timeZone: string
  localDate: string
  localTime: string
}

/**
 * The single instant the owner meant. Refuses nonexistent times, and
 * ambiguous ones unless offsetMinutes picks one of the two candidates.
 */
export function chooseInstant(input: LocalTimeInput): RuleResult<ResolvedTime> {
  const r = resolveLocalTime(input.localDate, input.localTime, input.timeZone)
  if (r.kind === "invalid")
    return fail(
      "Enter a valid date (YYYY-MM-DD), time (HH:MM) and IANA time zone.",
    )
  if (r.kind === "nonexistent")
    return fail(
      `${input.localDate} ${input.localTime} doesn't exist in ${input.timeZone} (the clocks skip it). Choose another time.`,
    )
  const candidates = r.kind === "unique" ? [r] : r.candidates
  if (input.offsetMinutes !== undefined) {
    const match = candidates.find(
      (c) => c.offsetMinutes === input.offsetMinutes,
    )
    if (!match)
      return fail(
        `UTC offset ${input.offsetMinutes} minutes isn't valid for ${input.localDate} ${input.localTime} in ${input.timeZone}.`,
      )
    return { ok: true, value: { ...match, ...pick(input) } }
  }
  if (r.kind === "ambiguous")
    return fail(
      `${input.localDate} ${input.localTime} happens twice in ${input.timeZone} (the clocks go back). Choose UTC offset ${r.candidates
        .map((c) => c.offsetMinutes)
        .join(" or ")} minutes.`,
    )
  return { ok: true, value: { ...r, ...pick(input) } }
}

const pick = (i: LocalTimeInput) => ({
  timeZone: i.timeZone,
  localDate: i.localDate,
  localTime: i.localTime,
})

export interface Placement {
  instant: number
  quotaDate: string
}

/**
 * Checks a resolved instant against time and window rules and returns the
 * owner-zone quota date. The display zone never decides the quota day.
 */
export function placeInstant(
  instant: number,
  settings: Pick<TempoSettings, "ownerTimeZone" | "windows">,
  now: number,
): RuleResult<Placement> {
  if (instant <= now) return fail("Choose a time in the future.")
  if (instant > now + TEMPO_LIMITS.horizonDays * 86_400_000)
    return fail(`Schedule at most ${TEMPO_LIMITS.horizonDays} days ahead.`)
  if (!insideWindows(instant, settings.ownerTimeZone, settings.windows))
    return fail("That time is outside your publishing windows.")
  return {
    ok: true,
    value: { instant, quotaDate: localDateOf(instant, settings.ownerTimeZone) },
  }
}

/** Capacity check for one owner-zone day, given the active schedules already on it. */
export function quotaProblem(
  settings: Pick<TempoSettings, "dailyLimit" | "platformLimits">,
  platform: TicketPlatform,
  used: { total: number; platform: number },
) {
  if (used.total >= settings.dailyLimit)
    return `That day already has ${used.total} of ${settings.dailyLimit} scheduled videos.`
  const cap = settings.platformLimits[platform]
  if (cap !== undefined && used.platform >= cap)
    return `That day already has ${used.platform} of ${cap} scheduled videos for this platform.`
  return null
}

/** Derived owner-facing state. Due never means Published. */
export function deriveState(
  row: { status: ScheduleStatus; invalidatedAt: unknown; scheduledAt: number },
  now: number,
): ScheduleState {
  if (row.status === "cancelled") return "cancelled"
  if (row.status === "superseded") return "superseded"
  if (row.invalidatedAt) return "needs_attention"
  return row.scheduledAt <= now ? "due" : "scheduled"
}

export interface DayUsage {
  total: number
  platforms: Partial<Record<TicketPlatform, number>>
}

export interface SlotSuggestion {
  scheduledAt: string
  quotaDate: string
  /** Owner-zone wall clock. */
  ownerLocalTime: string
  remainingForDay: number
}

const addDays = (date: string, days: number) => {
  const [y, m, d] = date.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}
const weekdayOf = (date: string) => {
  const [y, m, d] = date.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/**
 * Deterministic open slots, earliest first, at most one per owner-zone day.
 * Candidate times are each publishing window's start on that day (or the
 * preferred owner-local time when there are no windows). Skipped: times in
 * a DST gap; in a DST overlap the earlier instant is used. Advisory only:
 * creating a schedule rechecks everything under locks.
 */
export function suggestSlots(options: {
  settings: Pick<
    TempoSettings,
    "ownerTimeZone" | "windows" | "dailyLimit" | "platformLimits"
  >
  platform: TicketPlatform
  usage: ReadonlyMap<string, DayUsage>
  /** Suggestions are strictly after this instant. */
  after: number
  now: number
  /** "HH:MM" in the owner zone; used when there are no windows. */
  preferredTime?: string
  count: number
  scanDays?: number
}): SlotSuggestion[] {
  const { settings, platform, usage, now, count } = options
  const zone = settings.ownerTimeZone
  const out: SlotSuggestion[] = []
  const first = localDateOf(Math.max(options.after, now), zone)
  for (let i = 0; i < (options.scanDays ?? 60) && out.length < count; i++) {
    const day = addDays(first, i)
    const used = usage.get(day) ?? { total: 0, platforms: {} }
    const problem = quotaProblem(settings, platform, {
      total: used.total,
      platform: used.platforms[platform] ?? 0,
    })
    if (problem) continue
    const weekday = weekdayOf(day)
    const times =
      settings.windows.length === 0
        ? [options.preferredTime ?? "09:00"]
        : settings.windows
            .filter((w) => w.days.includes(weekday))
            .map((w) => w.start)
            .sort()
    for (const time of times) {
      const r = resolveLocalTime(day, time, zone)
      const instant =
        r.kind === "unique"
          ? r.instant
          : r.kind === "ambiguous"
            ? r.candidates[0].instant
            : null
      if (instant === null) continue
      if (!placeInstant(instant, settings, now).ok || instant <= options.after)
        continue
      const cap = Math.min(
        settings.dailyLimit - used.total,
        (settings.platformLimits[platform] ?? Infinity) -
          (used.platforms[platform] ?? 0),
      )
      out.push({
        scheduledAt: new Date(instant).toISOString(),
        quotaDate: day,
        ownerLocalTime: time,
        remainingForDay: cap,
      })
      break
    }
  }
  return out
}
