import { describe, expect, it } from "vitest"

import {
  BOTH_SHOPS_BONUS,
  commissionText,
  DEFAULT_PICK_SETTINGS,
  parseCandidates,
  pickCountFor,
  pickShops,
  rankPicks,
  scoreCandidate,
  screenCandidate,
  shopGroup,
  type TrendCandidate,
} from "@/lib/scout/picks"
import { readPickSettings } from "@/server/scout/picks-config"

const S = DEFAULT_PICK_SETTINGS
// 2026-12-12 is a Saturday; 2026-12-14 a Monday; 2026-12-13 a Sunday.
const SATURDAY = new Date("2026-12-12T04:00:00Z")
const MONDAY = new Date("2026-12-14T04:00:00Z")

let n = 0
function candidate(over: Partial<TrendCandidate> = {}): TrendCandidate {
  n += 1
  return {
    key: `k${n}`,
    name: `Product ${n}`,
    source: "tiktok_shop",
    url: null,
    market: "PH",
    pricePhp: 299,
    angle: "kitchen_hacks",
    affiliate: { available: true, commissionXtra: false, ratePercent: 10 },
    signals: { sold: 1000, rank: null },
    notes: null,
    alsoOn: [],
    details: null,
    affiliateUrl: null,
    offerUrl: null,
    ...over,
  }
}

describe("commission text", () => {
  it("shows the rate, Xtra, or why there is none", () => {
    const aff = (a: Partial<TrendCandidate["affiliate"]>) =>
      candidate({
        affiliate: {
          available: true,
          commissionXtra: false,
          ratePercent: 10,
          ...a,
        },
      })
    expect(
      commissionText(aff({ commissionXtra: true, ratePercent: 17.5 })),
    ).toBe("17.5% · Xtra")
    expect(commissionText(aff({}))).toBe("10%")
    expect(commissionText(aff({ ratePercent: null }))).toBe("Rate unknown")
    expect(commissionText(aff({ available: false }))).toBe("No affiliate yet")
  })
})

describe("daily pick count", () => {
  it("is 10 on weekdays and 20 on Saturdays, in Manila time", () => {
    expect(pickCountFor(MONDAY, S)).toBe(10)
    expect(pickCountFor(SATURDAY, S)).toBe(20)
    // Friday 17:00 UTC is already Saturday 01:00 in Manila.
    expect(pickCountFor(new Date("2026-12-11T17:00:00Z"), S)).toBe(20)
    expect(pickCountFor(new Date("2026-12-13T04:00:00Z"), S)).toBe(10)
  })

  it("reads the counts from settings and ignores bad values", () => {
    const s = readPickSettings({
      DESKVERSE_PICKS_WEEKDAY: "5",
      DESKVERSE_PICKS_SATURDAY: "12",
      DESKVERSE_PICKS_SUNDAY: "0",
      DESKVERSE_PICKS_NICHE_PERCENT: "40",
      DESKVERSE_PICKS_TIMEZONE: "Not/AZone",
      DESKVERSE_PICKS_MIN_PRICE_PHP: "900",
      DESKVERSE_PICKS_MAX_PRICE_PHP: "500",
    })
    expect(s.weekdayCount).toBe(5)
    expect(s.saturdayCount).toBe(12)
    expect(s.sundayCount).toBe(0)
    expect(s.nichePercent).toBe(80)
    expect(s.timeZone).toBe("Asia/Manila")
    expect([s.minPricePhp, s.maxPricePhp]).toEqual([100, 1000])
    expect(readPickSettings({})).toEqual(S)
  })
})

describe("screening", () => {
  it("needs an affiliate program, the PH market and a PHP 100–1,000 price", () => {
    expect(screenCandidate(candidate(), S)).toEqual([])
    expect(
      screenCandidate(
        candidate({
          affiliate: {
            available: false,
            commissionXtra: false,
            ratePercent: null,
          },
        }),
        S,
      ),
    ).toEqual(["No affiliate program for this product."])
    expect(screenCandidate(candidate({ market: "SG" }), S)).toHaveLength(1)
    expect(screenCandidate(candidate({ pricePhp: 99 }), S)).toHaveLength(1)
    expect(screenCandidate(candidate({ pricePhp: 1001 }), S)).toHaveLength(1)
    expect(screenCandidate(candidate({ pricePhp: 1000 }), S)).toEqual([])
  })

  it("only takes Shopee products whose seller offers Commission Xtra", () => {
    const noXtra = candidate({ source: "shopee" })
    expect(screenCandidate(noXtra, S)[0]).toMatch(/Commission Xtra/)
    const xtra = candidate({
      source: "shopee",
      affiliate: { available: true, commissionXtra: true, ratePercent: 12 },
    })
    expect(screenCandidate(xtra, S)).toEqual([])
  })
})

describe("ranking", () => {
  it("scores sales, rank and commission and knows nothing about the unknown", () => {
    const empty = candidate({
      affiliate: { available: true, commissionXtra: false, ratePercent: null },
      signals: { sold: null, rank: null },
    })
    expect(scoreCandidate(empty)).toBe(0)
    const strong = candidate({
      affiliate: { available: true, commissionXtra: true, ratePercent: 20 },
      signals: { sold: 100_000, rank: 1 },
    })
    expect(scoreCandidate(strong)).toBe(100)
  })

  it("splits 80% niche and 20% outside trends, and flags the trends", () => {
    const niche = Array.from({ length: 30 }, (_, i) =>
      candidate({ signals: { sold: 1000 + i, rank: null } }),
    )
    const trends = Array.from({ length: 10 }, () =>
      candidate({ angle: null, signals: { sold: 50_000, rank: 1 } }),
    )
    const list = rankPicks([...niche, ...trends], S, SATURDAY)
    expect(list.count).toBe(20)
    expect([list.nicheSlots, list.trendSlots]).toEqual([16, 4])
    expect(list.picks).toHaveLength(20)
    expect(list.picks.filter((p) => p.outsideTrend)).toHaveLength(4)
    expect(list.picks.map((p) => p.rank)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    )
    expect(list.reserve).toHaveLength(20)
    expect(list.weekday).toBe("Sat")
    expect(list.date).toBe("2026-12-12")
    expect(list.warnings).toEqual([])
  })

  it("fills a short niche with trends, warns, and reports rejected products", () => {
    const list = rankPicks(
      [
        candidate(),
        candidate({ angle: null }),
        candidate({ angle: null }),
        candidate({ source: "shopee" }),
      ],
      { ...S, weekdayCount: 3 },
      MONDAY,
    )
    expect(list.picks).toHaveLength(3)
    expect(list.rejected).toHaveLength(1)
    expect(list.warnings[0]).toMatch(/niche/)
    const short = rankPicks([candidate()], S, MONDAY)
    expect(short.warnings[0]).toMatch(/Only 1 eligible/)
  })

  it("drops duplicates from the scan", () => {
    const a = candidate()
    const list = rankPicks([a, { ...a }], S, MONDAY)
    expect(list.picks).toHaveLength(1)
    expect(list.rejected[0].reasons).toContain("Listed twice in the scan.")
  })
})

describe("parsing the trend scan", () => {
  it("reads products and reports problems instead of guessing", () => {
    const ok = parseCandidates([
      {
        name: "Silicone sink strainer",
        source: "shopee",
        url: "https://shopee.ph/x",
        pricePhp: 149,
        angle: "kitchen_hacks",
        affiliate: { available: true, commissionXtra: true, ratePercent: 12 },
        signals: { sold: 12000 },
        details: " Material: silicone\nDiameter: 11 cm ",
        affiliateUrl: "https://s.shopee.ph/AbC123",
      },
      {
        name: "Bad link",
        source: "shopee",
        pricePhp: 99,
        angle: null,
        affiliateUrl: "javascript:alert(1)",
      },
    ])
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.candidates[0].details).toBe(
        "Material: silicone\nDiameter: 11 cm",
      )
      expect(ok.candidates[0].key).toBe("https://shopee.ph/x")
      expect(ok.candidates[0].market).toBe("PH")
      expect(ok.candidates[0].signals.rank).toBeNull()
      expect(ok.candidates[0].affiliateUrl).toBe("https://s.shopee.ph/AbC123")
      expect(ok.candidates[1].affiliateUrl).toBeNull()
      expect(ok.candidates[0].offerUrl).toBeNull()
    }
    const offers = parseCandidates([
      {
        name: "From the shop link",
        source: "shopee",
        url: "https://shopee.ph/product/741175622/19379535175",
        pricePhp: 109,
        angle: null,
      },
      {
        name: "Given",
        source: "shopee",
        url: "https://shopee.ph/x",
        pricePhp: 99,
        angle: null,
        offerUrl: "https://affiliate.shopee.ph/offer/product_offer/42",
      },
      {
        name: "Not Shopee Affiliate",
        source: "shopee",
        pricePhp: 99,
        angle: null,
        offerUrl: "https://evil.example/offer",
      },
      {
        name: "TikTok",
        source: "tiktok_shop",
        url: "https://shopee.ph/product/1/2",
        pricePhp: 99,
        angle: null,
      },
    ])
    expect(offers.ok).toBe(true)
    if (offers.ok) {
      expect(offers.candidates.map((c) => c.offerUrl)).toEqual([
        "https://affiliate.shopee.ph/offer/product_offer/19379535175",
        "https://affiliate.shopee.ph/offer/product_offer/42",
        null,
        null,
      ])
    }
    const bad = parseCandidates([{ source: "lazada", angle: "beauty" }, 3])
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.problems.length).toBeGreaterThanOrEqual(4)
    expect(parseCandidates({}).ok).toBe(false)
  })
})

describe("shops (Shopee, TikTok Shop or both)", () => {
  it("groups a product by the shops it is sold on", () => {
    expect(shopGroup(candidate())).toBe("tiktok_shop")
    expect(shopGroup(candidate({ source: "shopee" }))).toBe("shopee")
    const both = candidate({
      source: "shopee",
      alsoOn: [{ source: "tiktok_shop", url: null }],
    })
    expect(shopGroup(both)).toBe("both")
    expect(pickShops(both)).toEqual(["shopee", "tiktok_shop"])
  })

  it("ranks a product sold on both shops higher and says why", () => {
    const one = candidate({ name: "One shop" })
    const two = candidate({
      name: "Two shops",
      alsoOn: [{ source: "shopee", url: null }],
    })
    expect(scoreCandidate(two)).toBe(scoreCandidate(one) + BOTH_SHOPS_BONUS)
    const list = rankPicks([one, two], S, new Date("2026-12-14T04:00:00Z"))
    expect(list.picks[0].candidate.name).toBe("Two shops")
    expect(list.picks[0].why).toContain("Also on Shopee")
  })

  it("reads alsoOn from the scan and drops odd entries", () => {
    const r = parseCandidates([
      {
        name: "Sink rack",
        source: "shopee",
        pricePhp: 299,
        alsoOn: [
          "tiktok_shop",
          { source: "tiktok_shop", url: "https://x" },
          "shopee",
          "lazada",
          { url: "https://y" },
        ],
      },
      { name: "Plain", source: "tiktok_shop", pricePhp: 199 },
    ])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.candidates[0].alsoOn).toEqual([
      { source: "tiktok_shop", url: null },
    ])
    expect(r.candidates[1].alsoOn).toEqual([])
  })
})
