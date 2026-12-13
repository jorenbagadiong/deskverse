/**
 * Daily product picks (Higgsfield workflow, step 1). Client-safe, pure.
 *
 * Scout never browses Shopee or TikTok Shop: their pages need JavaScript,
 * logins and bot checks. A separate trend-scan step (done by hand with
 * Claude) produces a list of candidate products; this module screens and
 * ranks that list into the day's picks for the owner to approve.
 *
 * Rules (agreed with the owner, 2026-12-12):
 * - Market: the Philippines, prices PHP 100–1,000 (settings).
 * - Main niche: home & kitchen gadgets (kitchen hacks, small-space storage,
 *   cleaning gadgets, money-saving / rainy-season items). Pets is a side
 *   niche and counts toward the niche share.
 * - About 80% niche, 20% big outside trends. Outside trends are flagged.
 * - Only products that can be promoted through an affiliate program.
 * - Shopee: only products whose seller offers Commission Xtra, because
 *   Shopee Video pays 0% base commission without it.
 * - 10 picks on weekdays, 20 on Saturdays (settings), counted in the
 *   owner's time zone.
 */

export const PICK_SOURCES = ["shopee", "tiktok_shop"] as const
export type PickSource = (typeof PICK_SOURCES)[number]

export const PICK_SOURCE_LABEL: Record<PickSource, string> = {
  shopee: "Shopee",
  tiktok_shop: "TikTok Shop",
}

/**
 * Which shops a product can earn on, for the Top picks filter: both shops
 * (one video earns on TikTok and Shopee Video), or only one of them.
 */
export const SHOP_GROUPS = ["both", "shopee", "tiktok_shop"] as const
export type ShopGroup = (typeof SHOP_GROUPS)[number]

export const SHOP_GROUP_LABEL: Record<ShopGroup, string> = {
  both: "Both shops",
  shopee: "Shopee only",
  tiktok_shop: "TikTok Shop only",
}

/** Score bonus for a product sold on both shops (it can earn twice). */
export const BOTH_SHOPS_BONUS = 10

export const NICHE_ANGLES = [
  "kitchen_hacks",
  "small_space_storage",
  "cleaning_gadgets",
  "money_saving",
  "pets",
] as const
export type NicheAngle = (typeof NICHE_ANGLES)[number]

export const NICHE_ANGLE_LABEL: Record<NicheAngle, string> = {
  kitchen_hacks: "Kitchen hacks",
  small_space_storage: "Small-space storage",
  cleaning_gadgets: "Cleaning gadgets",
  money_saving: "Money-saving / rainy-season",
  pets: "Pets (side niche)",
}

export const PICK_NICHE = {
  id: "home-kitchen",
  label: "Home & kitchen gadgets",
  angles: NICHE_ANGLES,
} as const

export interface TrendCandidate {
  /** Stable key from the trend scan (for example the product URL). */
  key: string
  name: string
  source: PickSource
  url: string | null
  market: string
  pricePhp: number
  /** A niche angle, or null for a product outside the niche (a big trend). */
  angle: NicheAngle | null
  affiliate: {
    /** The product can be promoted through the source's affiliate program. */
    available: boolean
    /** Shopee seller "Commission Xtra" (XTRA) is on for this product. */
    commissionXtra: boolean
    /** Total commission rate in percent, when the scan saw it. */
    ratePercent: number | null
  }
  signals: {
    /** Units sold, as the listing shows it (for example 10k+ → 10000). */
    sold: number | null
    /** Position in a top-seller list (1 = best), when known. */
    rank: number | null
  }
  notes: string | null
  /**
   * The same product (same look) sold on the other shop, as the trend scan
   * found it: its link there, when known. Empty when it wasn't found or
   * wasn't checked.
   */
  alsoOn: { source: PickSource; url: string | null }[]
  /**
   * The listing's own text (title, specifications, description) as the
   * trend scan read it from the shop's product page, for Scout (see
   * lib/scout/listing-text.ts). Approve fills it in for the owner.
   */
  details: string | null
  /**
   * The owner's own affiliate link for this product (for example a
   * https://s.shopee.ph/… short link from Shopee Affiliate's Get Link), when
   * the trend scan made one. Approve fills it in for the owner.
   */
  affiliateUrl: string | null
  /**
   * The product's offer page in Shopee Affiliate
   * (https://affiliate.shopee.ph/offer/product_offer/<itemId>), where the
   * owner can see the offer details and ask the seller for a sample. Only a
   * link for the owner to open: Scout never reads it.
   */
  offerUrl: string | null
}

/** Longest `details` kept from a trend scan (tidied to LISTING_TEXT_MAX later). */
export const PICK_DETAILS_MAX = 8_000

/** Every shop the product is sold on: its own first, then the others. */
export function pickShops(c: TrendCandidate): PickSource[] {
  const shops: PickSource[] = [c.source]
  for (const o of c.alsoOn) if (!shops.includes(o.source)) shops.push(o.source)
  return shops
}

/** The Top picks group: both shops, or the only shop it is sold on. */
export function shopGroup(c: TrendCandidate): ShopGroup {
  return pickShops(c).length > 1 ? "both" : c.source
}

export interface PickSettings {
  weekdayCount: number
  saturdayCount: number
  sundayCount: number
  /** Share of picks from the niche, in percent (the rest are outside trends). */
  nichePercent: number
  minPricePhp: number
  maxPricePhp: number
  market: string
  /** IANA time zone used to decide the day of the week. */
  timeZone: string
}

export const DEFAULT_PICK_SETTINGS: PickSettings = {
  weekdayCount: 10,
  saturdayCount: 20,
  sundayCount: 10,
  nichePercent: 80,
  minPricePhp: 100,
  maxPricePhp: 1_000,
  market: "PH",
  timeZone: "Asia/Manila",
}

export interface Pick {
  rank: number
  candidate: TrendCandidate
  score: number
  /** True for a big trend outside the niche: the owner should look twice. */
  outsideTrend: boolean
  /** Why it was picked, in plain words. */
  why: string[]
}

export interface RejectedCandidate {
  candidate: TrendCandidate
  reasons: string[]
}

/** The owner's decision on one pick (Top picks → Approve / Skip). */
export type PickDecision =
  | {
      status: "approved"
      decidedAt: string
      ticketId: string
      ticketNumber: string
    }
  | { status: "skipped"; decidedAt: string }

export interface PickList {
  date: string
  weekday: string
  count: number
  nicheSlots: number
  trendSlots: number
  picks: Pick[]
  /** Eligible but not picked today (ranked), so the owner can swap. */
  reserve: Pick[]
  rejected: RejectedCandidate[]
  /** Plain warnings, for example "only 6 eligible products". */
  warnings: string[]
}

/** The day of the week in a time zone, for example "Sat". */
export function weekdayIn(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone })
    .format(date)
    .slice(0, 3)
}

/** The calendar date (YYYY-MM-DD) in a time zone. */
export function dateIn(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).format(date)
}

/** How many picks the owner wants on this day. */
export function pickCountFor(date: Date, settings: PickSettings) {
  const day = weekdayIn(date, settings.timeZone)
  if (day === "Sat") return settings.saturdayCount
  if (day === "Sun") return settings.sundayCount
  return settings.weekdayCount
}

/** Reasons a candidate can't be picked; empty when it is eligible. */
export function screenCandidate(
  c: TrendCandidate,
  settings: PickSettings,
): string[] {
  const reasons: string[] = []
  if (c.market.toUpperCase() !== settings.market.toUpperCase())
    reasons.push(`Not sold in the ${settings.market} market.`)
  if (!c.affiliate.available)
    reasons.push("No affiliate program for this product.")
  if (c.source === "shopee" && !c.affiliate.commissionXtra)
    reasons.push(
      "Shopee seller has no Commission Xtra, so Shopee Video would pay 0%.",
    )
  if (!(
    c.pricePhp >= settings.minPricePhp && c.pricePhp <= settings.maxPricePhp
  ))
    reasons.push(
      `Price PHP ${c.pricePhp} is outside PHP ${settings.minPricePhp}–${settings.maxPricePhp}.`,
    )
  return reasons
}

/**
 * A simple, explainable score: sales volume (log scale, up to 50),
 * top-seller rank (up to 25) and commission rate (up to 25), plus
 * BOTH_SHOPS_BONUS when it is sold on both shops. Unknown signals score 0,
 * so a well-documented product ranks above a vague one.
 */
export function scoreCandidate(c: TrendCandidate) {
  const sold = c.signals.sold ?? 0
  const soldScore = sold > 0 ? Math.min(Math.log10(sold) / 5, 1) * 50 : 0
  const rank = c.signals.rank
  const rankScore = rank && rank > 0 ? Math.max(0, 25 - (rank - 1)) : 0
  const rate = c.affiliate.ratePercent ?? 0
  const rateScore = Math.min(Math.max(rate, 0) / 20, 1) * 25
  const bothScore = shopGroup(c) === "both" ? BOTH_SHOPS_BONUS : 0
  return Math.round((soldScore + rankScore + rateScore + bothScore) * 10) / 10
}

function reasonsFor(c: TrendCandidate) {
  const why: string[] = []
  if (c.angle) why.push(NICHE_ANGLE_LABEL[c.angle])
  else why.push("Big trend outside the niche")
  if (c.signals.sold) why.push(`${c.signals.sold.toLocaleString("en-US")} sold`)
  if (c.signals.rank) why.push(`#${c.signals.rank} in its top-seller list`)
  if (c.affiliate.ratePercent !== null)
    why.push(`${c.affiliate.ratePercent}% commission`)
  if (c.source === "shopee") why.push("Commission Xtra on")
  for (const o of c.alsoOn)
    if (o.source !== c.source)
      why.push(`Also on ${PICK_SOURCE_LABEL[o.source]}`)
  return why
}

/** Screens, scores and splits the candidates into today's picks. */
export function rankPicks(
  candidates: readonly TrendCandidate[],
  settings: PickSettings,
  now: Date,
): PickList {
  const count = pickCountFor(now, settings)
  const nicheSlots = Math.round((count * settings.nichePercent) / 100)
  const trendSlots = count - nicheSlots
  const rejected: RejectedCandidate[] = []
  const seen = new Set<string>()
  const eligible: Omit<Pick, "rank">[] = []
  for (const candidate of candidates) {
    const reasons = screenCandidate(candidate, settings)
    if (seen.has(candidate.key)) reasons.push("Listed twice in the scan.")
    seen.add(candidate.key)
    if (reasons.length) {
      rejected.push({ candidate, reasons })
      continue
    }
    eligible.push({
      candidate,
      score: scoreCandidate(candidate),
      outsideTrend: candidate.angle === null,
      why: reasonsFor(candidate),
    })
  }
  const byScore = (a: Omit<Pick, "rank">, b: Omit<Pick, "rank">) =>
    b.score - a.score || a.candidate.name.localeCompare(b.candidate.name)
  const niche = eligible.filter((p) => !p.outsideTrend).sort(byScore)
  const trends = eligible.filter((p) => p.outsideTrend).sort(byScore)

  const chosen = [...niche.slice(0, nicheSlots), ...trends.slice(0, trendSlots)]
  const warnings: string[] = []
  // Fill any shortfall from whatever is left, best first.
  const leftover = [
    ...niche.slice(nicheSlots),
    ...trends.slice(trendSlots),
  ].sort(byScore)
  while (chosen.length < count && leftover.length)
    chosen.push(leftover.shift()!)
  const niches = chosen.filter((p) => !p.outsideTrend).length
  if (chosen.length < count)
    warnings.push(
      `Only ${chosen.length} eligible products for ${count} picks: scan more products.`,
    )
  if (niches < nicheSlots && chosen.length >= count)
    warnings.push(
      `Only ${niches} niche products; outside trends filled the rest.`,
    )

  const picks = chosen.sort(byScore).map((p, i) => ({ ...p, rank: i + 1 }))
  const reserve = leftover.map((p, i) => ({ ...p, rank: picks.length + i + 1 }))
  return {
    date: dateIn(now, settings.timeZone),
    weekday: weekdayIn(now, settings.timeZone),
    count,
    nicheSlots,
    trendSlots,
    picks,
    reserve,
    rejected,
    warnings,
  }
}

// ---------------------------------------------------------------------------
// Parsing the trend-scan file
// ---------------------------------------------------------------------------

export type ParseResult =
  { ok: true; candidates: TrendCandidate[] } | { ok: false; problems: string[] }

const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null

const str = (v: unknown, max: number) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null

/**
 * `alsoOn`: the other shops selling the same product, as
 * `[{ "source": "tiktok_shop", "url": "https://…" }]` (a bare
 * `"tiktok_shop"` also works). Unknown shops, the product's own shop and
 * repeats are dropped; a missing or odd field means "not found".
 */
/** An https:// address without spaces, else null. */
function httpsUrl(v: unknown): string | null {
  const url = str(v, 2_000)
  return url && /^https:\/\/\S+$/.test(url) ? url : null
}

/**
 * `offerUrl`: the Shopee Affiliate offer page. Kept only when it is on
 * affiliate.shopee.ph; when missing, a Shopee pick's own link gives it (when
 * it is that offer page itself, or shopee.ph/product/<shopId>/<itemId>).
 */
function offerUrl(v: unknown, source: PickSource, url: string | null) {
  for (const given of [httpsUrl(v), source === "shopee" ? url : null]) {
    if (!given) continue
    try {
      if (new URL(given).hostname === "affiliate.shopee.ph") return given
    } catch {
      // not a URL: try the next one
    }
  }
  if (source !== "shopee" || !url) return null
  const m = /^https:\/\/shopee\.ph\/product\/\d+\/(\d+)(?:[/?#]|$)/.exec(url)
  return m ? `https://affiliate.shopee.ph/offer/product_offer/${m[1]}` : null
}

function parseAlsoOn(v: unknown, own: PickSource) {
  if (!Array.isArray(v)) return []
  const out: { source: PickSource; url: string | null }[] = []
  for (const item of v.slice(0, 5)) {
    const o =
      typeof item === "string"
        ? { source: item }
        : item && typeof item === "object"
          ? (item as Record<string, unknown>)
          : null
    if (!o || !(PICK_SOURCES as readonly unknown[]).includes(o.source)) continue
    const source = o.source as PickSource
    if (source === own || out.some((x) => x.source === source)) continue
    out.push({ source, url: str(o.url, 2_000) })
  }
  return out
}

/**
 * Reads the trend scan's JSON (an array of products). Unknown fields are
 * ignored; a product with a missing name, source or price is reported,
 * not guessed.
 */
export function parseCandidates(raw: unknown): ParseResult {
  if (!Array.isArray(raw))
    return { ok: false, problems: ["The trend scan must be a JSON array."] }
  if (raw.length > 500)
    return { ok: false, problems: ["At most 500 products per scan."] }
  const problems: string[] = []
  const candidates: TrendCandidate[] = []
  raw.forEach((item, i) => {
    const at = `Product ${i + 1}`
    if (!item || typeof item !== "object") {
      problems.push(`${at}: not an object.`)
      return
    }
    const o = item as Record<string, unknown>
    const name = str(o.name, 200)
    const source = o.source
    const price = num(o.pricePhp)
    const angle = o.angle ?? null
    const aff = (o.affiliate ?? {}) as Record<string, unknown>
    const sig = (o.signals ?? {}) as Record<string, unknown>
    if (!name) problems.push(`${at}: missing name.`)
    if (!(PICK_SOURCES as readonly unknown[]).includes(source))
      problems.push(`${at}: source must be "shopee" or "tiktok_shop".`)
    if (price === null) problems.push(`${at}: missing pricePhp.`)
    if (angle !== null && !(NICHE_ANGLES as readonly unknown[]).includes(angle))
      problems.push(
        `${at}: angle must be one of ${NICHE_ANGLES.join(", ")} or null.`,
      )
    if (
      !name ||
      price === null ||
      !(PICK_SOURCES as readonly unknown[]).includes(source)
    )
      return
    const url = str(o.url, 2_000)
    candidates.push({
      key: str(o.key, 2_000) ?? url ?? `${source}:${name.toLowerCase()}`,
      name,
      source: source as PickSource,
      url,
      market: str(o.market, 8) ?? "PH",
      pricePhp: price,
      angle: (NICHE_ANGLES as readonly unknown[]).includes(angle)
        ? (angle as NicheAngle)
        : null,
      affiliate: {
        available: aff.available === true,
        commissionXtra: aff.commissionXtra === true,
        ratePercent: num(aff.ratePercent),
      },
      signals: { sold: num(sig.sold), rank: num(sig.rank) },
      notes: str(o.notes, 500),
      alsoOn: parseAlsoOn(o.alsoOn, source as PickSource),
      details: str(o.details, PICK_DETAILS_MAX),
      affiliateUrl: httpsUrl(o.affiliateUrl),
      offerUrl: offerUrl(o.offerUrl, source as PickSource, url),
    })
  })
  return problems.length ? { ok: false, problems } : { ok: true, candidates }
}

/** How far an approved pick's work has got (Ready → Scout → Quill). */
export type PickProgress =
  | { stage: "draft"; message: string }
  | { stage: "research-off"; message: string }
  | { stage: "needs-reference"; message: string }
  | { stage: "researching"; runId: string }
  | { stage: "research-stopped"; runId: string; message: string }
  | { stage: "writing"; runId: string }
  | { stage: "script-stopped"; runId: string; message: string }
  | { stage: "script-ready"; runId: string; scriptId: string }
  | {
      stage: "video-ready"
      runId: string
      scriptId: string
      /** Empty when the video is fine (vertical 9:16, 5–90 s). */
      problems: string[]
    }
  | { stage: "finished"; runId: string; scriptId: string; passed: boolean }
  | { stage: "approved"; runId: string; scriptId: string }

/** A candidate's commission, as the affiliate offer page shows it. */
export function commissionText(c: TrendCandidate): string {
  const a = c.affiliate
  if (!a.available) return "No affiliate yet"
  const rate = a.ratePercent === null ? "Rate unknown" : `${a.ratePercent}%`
  return a.commissionXtra ? `${rate} · Xtra` : rate
}
