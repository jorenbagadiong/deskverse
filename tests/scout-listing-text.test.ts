import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  FIXTURE_PRODUCTS,
  startFixtureSites,
  type FixtureSites,
} from "../scripts/scout/fixture-sites"
import {
  LISTING_MARKER,
  LISTING_TEXT_MAX,
  listingTextOf,
  normalizeListingText,
  PASTED_LISTING_URL,
  withListingText,
} from "@/lib/scout/listing-text"
import type { ResearchReport } from "@/lib/scout/types"
import { MIN_ELIGIBLE_FACTS, selectFacts } from "@/server/quill/select"
import { readScoutConfig } from "@/server/scout/config"
import { DEFAULT_FETCH_LIMITS, ScoutFetcher } from "@/server/scout/net/fetcher"
import { testNetwork } from "@/server/scout/net/test-network"
import {
  isAffiliateDashboardUrl,
  parsePickAction,
  PickActionError,
} from "@/server/scout/picks-approve"
import { researchProduct, type ResearchDeps } from "@/server/scout/research"

/**
 * Shopee and TikTok Shop picks: the owner pastes the listing's text at
 * Approve (Scout never runs JavaScript or searches the web), and Scout
 * reads it as a seller-listing source. No database.
 */

const PASTED = [
  "Lumen Desk Lamp L5 Dimmable LED",
  "✅ Brightness: 800 lumens",
  "Colour temperature\t3000-6500K",
  "• Power: 10 W",
  "",
  "",
  "Perfect for study and work!",
].join("\r\n")

describe("pasted listing text", () => {
  it("tidies bullets and tab-separated rows into Label: value lines", () => {
    expect(normalizeListingText(PASTED)).toBe(
      [
        "Lumen Desk Lamp L5 Dimmable LED",
        "Brightness: 800 lumens",
        "Colour temperature: 3000-6500K",
        "Power: 10 W",
        "",
        "Perfect for study and work!",
      ].join("\n"),
    )
    expect(
      normalizeListingText("x".repeat(LISTING_TEXT_MAX + 50)),
    ).toHaveLength(LISTING_TEXT_MAX)
  })

  it("lives after a marker in the notes and can be replaced or removed", () => {
    const notes = withListingText("From Scout's top picks.", PASTED)
    expect(
      notes.startsWith(`From Scout's top picks.\n\n${LISTING_MARKER}\n`),
    ).toBe(true)
    expect(listingTextOf(notes)).toBe(normalizeListingText(PASTED))
    const replaced = withListingText(notes, "Capacity: 1 L")
    expect(listingTextOf(replaced)).toBe("Capacity: 1 L")
    expect(replaced.split(LISTING_MARKER)).toHaveLength(2)
    expect(withListingText(notes, "  ")).toBe("From Scout's top picks.")
    expect(listingTextOf("Just notes")).toBe("")
    expect(listingTextOf(undefined)).toBe("")
  })

  it("is accepted at Approve and by the details action", () => {
    expect(
      parsePickAction({
        action: "approve",
        key: "k",
        affiliateUrl: "https://s.shopee.ph/x",
        listingText: " Capacity: 1 L ",
      }),
    ).toEqual({
      action: "approve",
      key: "k",
      affiliateUrl: "https://s.shopee.ph/x",
      listingText: "Capacity: 1 L",
    })
    expect(
      parsePickAction({ action: "details", key: "k", listingText: "A: b" }),
    ).toEqual({ action: "details", key: "k", listingText: "A: b" })
    expect(() =>
      parsePickAction({ action: "details", key: "k", listingText: " " }),
    ).toThrow(PickActionError)
    expect(() =>
      parsePickAction({
        action: "details",
        key: "k",
        listingText: "x".repeat(LISTING_TEXT_MAX * 2 + 1),
      }),
    ).toThrow(/too long/)
  })
})

describe("Scout reads pasted listing details", () => {
  let sites: FixtureSites
  beforeAll(async () => {
    sites = await startFixtureSites({ hang: ["hang.example"] })
  })
  afterAll(() => sites.close())

  const deps = (): ResearchDeps => ({
    fetcher: new ScoutFetcher(testNetwork({ port: sites.port }), {
      ...DEFAULT_FETCH_LIMITS,
      hostIntervalMs: 0,
      requestTimeoutMs: 2_000,
    }),
    config: readScoutConfig({ DESKVERSE_SCOUT_RETRIEVAL: "on" }),
    ollama: null,
    now: () => new Date("2026-12-13T10:00:00Z"),
  })
  const ctx = () => ({
    attempt: 1,
    maxAttempts: 1,
    signal: new AbortController().signal,
  })

  it("reports from the pasted text when every page is unreadable (JavaScript, CAPTCHA…)", async () => {
    const out = await researchProduct(
      {
        ...FIXTURE_PRODUCTS.lamp,
        notes: withListingText("From Scout's top picks.", PASTED),
      },
      ctx(),
      deps(),
    )
    expect(out.kind).toBe("report")
    if (out.kind !== "report") return
    const [pasted, ...pages] = out.sources
    expect(pasted).toMatchObject({
      key: "S1",
      requestedUrl: PASTED_LISTING_URL,
      referenceKind: "listing",
      outcome: "ok",
      identified: true,
      trust: "seller_listing",
      transport: null,
      contentType: "text/plain",
    })
    expect(pasted.contentSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(pasted.position).toBe(FIXTURE_PRODUCTS.lamp.references.length)
    // The shop pages were still tried, and still failed honestly.
    expect(pages.map((s) => s.outcome)).toContain("javascript_required")
    expect(pages.every((s) => s.outcome !== "ok")).toBe(true)

    const { brief, claims } = out.analysis
    expect(brief.status).toBe("complete")
    // The owner's own claim is now checked against the listing text.
    expect(
      claims.find((c) => c.origin === "owner" && c.attribute === "Brightness"),
    ).toMatchObject({ status: "supported" })
    expect(
      claims.some(
        (c) => c.origin === "source" && /3000-6500K/.test(c.value ?? ""),
      ),
    ).toBe(true)
    expect(brief.limitations.join(" ")).toMatch(/js\.example/)

    // …and Quill has enough facts to write from it.
    const report = {
      sources: out.sources.map((s) => {
        const copy: Record<string, unknown> = { ...s }
        for (const k of ["content", "productName", "modelFacts"]) delete copy[k]
        return copy
      }),
      claims,
      evidence: {
        items: out.analysis.evidence,
        total: out.analysis.evidence.length,
        offset: 0,
        limit: out.analysis.evidence.length,
      },
      brief,
    } as unknown as ResearchReport
    expect(selectFacts(report).eligible.length).toBeGreaterThanOrEqual(
      MIN_ELIGIBLE_FACTS,
    )
  })

  it("needs no reference link at all when details are pasted (TikTok Shop picks)", async () => {
    const before = sites.requests.length
    const out = await researchProduct(
      {
        name: "Lumen Desk Lamp L5",
        affiliateUrl: "https://go.affiliate.example/track?id=l5",
        notes: withListingText("", PASTED),
        references: [],
      },
      ctx(),
      deps(),
    )
    expect(out.kind).toBe("report")
    expect(sites.requests.length).toBe(before)
  })

  it("doesn't use a pasted text that is only a few characters", async () => {
    const out = await researchProduct(
      {
        name: "Lumen Desk Lamp L5",
        notes: withListingText("", "Lamp"),
        references: [],
      },
      ctx(),
      deps(),
    )
    expect(out.kind).toBe("needs_input")
    if (out.kind !== "needs_input") return
    expect(out.message).toMatch(/pasted listing details: The pasted listing/)
  })
})

describe("affiliate dashboard pages", () => {
  it("are not kept as research references", () => {
    expect(
      isAffiliateDashboardUrl(
        "https://affiliate.shopee.ph/offer/product_offer/28887753822",
      ),
    ).toBe(true)
    expect(
      isAffiliateDashboardUrl(
        "https://shopee.ph/product/1003952821/28887753822",
      ),
    ).toBe(false)
    expect(isAffiliateDashboardUrl("not a url")).toBe(false)
  })
})
