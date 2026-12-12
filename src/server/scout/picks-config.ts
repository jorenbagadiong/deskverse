import { DEFAULT_PICK_SETTINGS, type PickSettings } from "@/lib/scout/picks"

/**
 * Daily pick settings (Higgsfield workflow), from the environment
 * (.env.local). Out-of-range values fall back to the default.
 *
 *   DESKVERSE_PICKS_WEEKDAY        1–50     picks Monday–Friday (10)
 *   DESKVERSE_PICKS_SATURDAY       1–50     picks on Saturday (20)
 *   DESKVERSE_PICKS_SUNDAY         0–50     picks on Sunday (10)
 *   DESKVERSE_PICKS_NICHE_PERCENT  50–100   share from home & kitchen (80)
 *   DESKVERSE_PICKS_MIN_PRICE_PHP  0–100000 lowest price (100)
 *   DESKVERSE_PICKS_MAX_PRICE_PHP  1–100000 highest price (1000)
 *   DESKVERSE_PICKS_TIMEZONE       IANA zone for the day of the week (Asia/Manila)
 */

type Env = Readonly<Record<string, string | undefined>>

function int(
  env: Env,
  name: string,
  min: number,
  max: number,
  fallback: number,
) {
  const raw = env[name]
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  return /^\d+$/.test(raw) && value >= min && value <= max ? value : fallback
}

function timeZone(raw: string | undefined) {
  if (!raw) return DEFAULT_PICK_SETTINGS.timeZone
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: raw })
    return raw
  } catch {
    return DEFAULT_PICK_SETTINGS.timeZone
  }
}

export function readPickSettings(env: Env = process.env): PickSettings {
  const d = DEFAULT_PICK_SETTINGS
  const minPricePhp = int(
    env,
    "DESKVERSE_PICKS_MIN_PRICE_PHP",
    0,
    100_000,
    d.minPricePhp,
  )
  const maxPricePhp = int(
    env,
    "DESKVERSE_PICKS_MAX_PRICE_PHP",
    1,
    100_000,
    d.maxPricePhp,
  )
  const prices =
    minPricePhp < maxPricePhp
      ? { minPricePhp, maxPricePhp }
      : { minPricePhp: d.minPricePhp, maxPricePhp: d.maxPricePhp }
  return {
    weekdayCount: int(env, "DESKVERSE_PICKS_WEEKDAY", 1, 50, d.weekdayCount),
    saturdayCount: int(env, "DESKVERSE_PICKS_SATURDAY", 1, 50, d.saturdayCount),
    sundayCount: int(env, "DESKVERSE_PICKS_SUNDAY", 0, 50, d.sundayCount),
    nichePercent: int(
      env,
      "DESKVERSE_PICKS_NICHE_PERCENT",
      50,
      100,
      d.nichePercent,
    ),
    ...prices,
    market: d.market,
    timeZone: timeZone(env.DESKVERSE_PICKS_TIMEZONE),
  }
}
