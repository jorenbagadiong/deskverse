/**
 * Deterministic IANA time-zone arithmetic for Tempo (DV-007A Phase A).
 *
 * Client-safe and pure: it uses only the JavaScript runtime's Intl data
 * (ICU), never the machine's or PostgreSQL's session time zone. All instants
 * are whole minutes.
 */

const MINUTE = 60_000
const DAY = 86_400_000
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string) {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    })
    formatters.set(timeZone, f)
  }
  return f
}

let supported: Set<string> | null = null

/** A real IANA zone known to this runtime ("UTC" included). */
export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false
  supported ??= new Set([...Intl.supportedValuesOf("timeZone"), "UTC"])
  return supported.has(value)
}

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

export interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  /** 0 = Sunday … 6 = Saturday */
  weekday: number
}

export function zonedParts(instant: number, timeZone: string): ZonedParts {
  const parts: Record<string, string> = {}
  for (const p of formatter(timeZone).formatToParts(new Date(instant)))
    parts[p.type] = p.value
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday],
  }
}

/** Local minus UTC, in minutes, at this instant. */
export function offsetMinutes(instant: number, timeZone: string) {
  const p = zonedParts(instant, timeZone)
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  return Math.round((local - Math.floor(instant / MINUTE) * MINUTE) / MINUTE)
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0")

/** "YYYY-MM-DD" of the instant in the zone. */
export function localDateOf(instant: number, timeZone: string) {
  const p = zonedParts(instant, timeZone)
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`
}

/** "HH:MM" of the instant in the zone. */
export function localTimeOf(instant: number, timeZone: string) {
  const p = zonedParts(instant, timeZone)
  return `${pad(p.hour)}:${pad(p.minute)}`
}

export function parseLocalDate(value: unknown) {
  if (typeof value !== "string") return null
  const m = DATE.exec(value)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(Date.UTC(y, mo - 1, d))
  if (
    y < 2000 ||
    t.getUTCFullYear() !== y ||
    t.getUTCMonth() !== mo - 1 ||
    t.getUTCDate() !== d
  )
    return null
  return { year: y, month: mo, day: d }
}

export function parseLocalTime(value: unknown) {
  if (typeof value !== "string") return null
  const m = TIME.exec(value)
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null
}

export type LocalResolution =
  | { kind: "unique"; instant: number; offsetMinutes: number }
  | {
      kind: "ambiguous"
      candidates: { instant: number; offsetMinutes: number }[]
    }
  | { kind: "nonexistent" }
  | { kind: "invalid" }

/**
 * Every instant whose wall-clock time in `timeZone` is exactly
 * `localDate localTime`: none in a DST gap, two in a DST overlap.
 */
export function resolveLocalTime(
  localDate: string,
  localTime: string,
  timeZone: string,
): LocalResolution {
  const date = parseLocalDate(localDate)
  const time = parseLocalTime(localTime)
  if (!date || !time || !isValidTimeZone(timeZone)) return { kind: "invalid" }
  const naive = Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    time.hour,
    time.minute,
  )
  const offsets = new Set(
    [naive - DAY, naive, naive + DAY].map((t) => offsetMinutes(t, timeZone)),
  )
  const found = new Map<number, number>()
  for (const offset of offsets) {
    const instant = naive - offset * MINUTE
    const p = zonedParts(instant, timeZone)
    if (
      p.year === date.year &&
      p.month === date.month &&
      p.day === date.day &&
      p.hour === time.hour &&
      p.minute === time.minute
    )
      found.set(instant, offsetMinutes(instant, timeZone))
  }
  const candidates = [...found.entries()]
    .sort(([a], [b]) => a - b)
    .map(([instant, offsetMinutes]) => ({ instant, offsetMinutes }))
  if (candidates.length === 0) return { kind: "nonexistent" }
  if (candidates.length === 1) return { kind: "unique", ...candidates[0] }
  return { kind: "ambiguous", candidates }
}

/** Minutes since local midnight, and the weekday, in the zone. */
export function localClock(instant: number, timeZone: string) {
  const p = zonedParts(instant, timeZone)
  return { weekday: p.weekday, minutes: p.hour * 60 + p.minute }
}
