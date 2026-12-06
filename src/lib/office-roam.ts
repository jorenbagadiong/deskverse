/**
 * Free roam with a purpose (DV-002C): an employee who isn't working picks a
 * weighted reason to get up (coffee, the lounge, a game, a chat, the window,
 * the water cooler), walks there on the navigation graph, stays a while and
 * then picks again or goes back to their office.
 *
 * Pure and deterministic: randomness comes from a seeded generator whose
 * state lives in the reducer, so the same seed always gives the same day.
 * Tested in tests/roam.test.ts.
 */
import type { DestinationKind } from "./office-navigation"

export type RoamReason =
  "coffee" | "lounge" | "gaming" | "chat" | "window" | "water" | "nap"

export const ROAM_REASONS: readonly {
  reason: RoamReason
  destination: DestinationKind
  weight: number
}[] = [
  { reason: "coffee", destination: "pantry", weight: 3 },
  { reason: "lounge", destination: "lounge", weight: 2 },
  { reason: "gaming", destination: "gaming", weight: 2 },
  { reason: "chat", destination: "visit", weight: 2 },
  { reason: "water", destination: "cooler", weight: 2 },
  { reason: "window", destination: "window", weight: 1 },
  // Only Ledger has a beanbag (spotsFor("nap") is empty for everyone else).
  { reason: "nap", destination: "nap", weight: 2 },
]

/** Destinations that count as "out on a roam" (not the desk, not meetings). */
export const ROAM_DESTINATIONS: ReadonlySet<DestinationKind> = new Set(
  ROAM_REASONS.map((r) => r.destination),
)

/** Chance that someone done with one stop goes home instead of roaming on. */
export const RETURN_CHANCE = 0.5

/** mulberry32: a tiny, fast, well-distributed 32-bit PRNG. */
export function nextRandom(seed: number): { value: number; seed: number } {
  const next = (seed + 0x6d2b79f5) | 0
  let t = next
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296
  return { value, seed: next }
}

/**
 * Weighted choice among the reasons whose destination still has a free,
 * reachable spot. `roll` is in [0, 1). Returns null when nothing is free.
 */
export function chooseRoamReason(
  roll: number,
  available: ReadonlySet<DestinationKind>,
  exclude?: DestinationKind,
): (typeof ROAM_REASONS)[number] | null {
  const options = ROAM_REASONS.filter(
    (r) => available.has(r.destination) && r.destination !== exclude,
  )
  const total = options.reduce((sum, r) => sum + r.weight, 0)
  if (total === 0) return null
  let target = Math.min(Math.max(roll, 0), 0.999999) * total
  for (const option of options) {
    target -= option.weight
    if (target < 0) return option
  }
  return options.at(-1) ?? null
}
