import { describe, expect, it } from "vitest"

import { relayTime } from "@/components/relay/owner-time"

import {
  HISTORY_SEARCH_MAX,
  NO_FILTERS,
  eventItem,
  historyQueryString,
  logItem,
  mergeTimeline,
  parseHistoryQuery,
  shortId,
} from "@/lib/relay/history"
import {
  RETRACTED_LABEL,
  RETRACTED_SIMULATED_LABEL,
  RETRACTION_REASON_MAX,
  SIMULATED_LABEL,
  checkRetractionReason,
  retractionRefusal,
  statusLabel,
  type PublicationEvent,
  type PublicationLogEntry,
  type PublicationStatus,
} from "@/lib/relay/types"

/**
 * Relay history (DV-007B3): the merged timeline, the retraction rules and
 * the history list's query validation. Pure, no database.
 */

const P = "11111111-1111-4111-8111-111111111111"
const at = (s: number) =>
  new Date(Date.UTC(2026, 11, 5, 10, 0, s)).toISOString()

function event(
  over: Partial<PublicationEvent> & Pick<PublicationEvent, "kind">,
): PublicationEvent {
  return {
    id: `e-${over.kind}-${over.revision ?? 1}`,
    publicationId: P,
    revision: 1,
    reason: null,
    simulationRef: null,
    details: {},
    requestId: "aaaaaaaa-0000-4000-8000-000000000001",
    createdAt: at(0),
    ...over,
  } as PublicationEvent
}

function log(
  over: Partial<PublicationLogEntry> & Pick<PublicationLogEntry, "kind">,
): PublicationLogEntry {
  return {
    id: `l-${over.kind}`,
    publicationId: P,
    code: "simulation-failed",
    message: "The simulated posting step failed (demo failure).",
    details: {},
    requestId: "bbbbbbbb-0000-4000-8000-000000000002",
    createdAt: at(0),
    ...over,
  } as PublicationLogEntry
}

describe("the merged timeline", () => {
  it("orders status events and log entries by time, newest first", () => {
    const items = mergeTimeline(
      [
        event({ kind: "prepared", revision: 1, createdAt: at(0) }),
        event({ kind: "exported", revision: 2, createdAt: at(10) }),
        event({ kind: "simulated", revision: 3, createdAt: at(30) }),
      ],
      [log({ kind: "simulation_failed", createdAt: at(20) })],
    )
    expect(items.map((i) => i.kind)).toEqual([
      "simulated",
      "simulation_failed",
      "exported",
      "prepared",
    ])
  })

  it("is deterministic for equal times (events first, higher revision first)", () => {
    const events = [
      event({ kind: "prepared", revision: 1 }),
      event({ kind: "exported", revision: 2 }),
    ]
    const entries = [
      log({ kind: "package_rebuilt", id: "l-1" }),
      log({ kind: "package_rebuilt", id: "l-2" }),
    ]
    const a = mergeTimeline(events, entries).map((i) => i.key)
    const b = mergeTimeline([...events].reverse(), [...entries].reverse()).map(
      (i) => i.key,
    )
    expect(b).toEqual(a)
    expect(a.slice(0, 2)).toEqual(["event:e-exported-2", "event:e-prepared-1"])
  })

  it("handles an empty log (databases at 0010) and no events", () => {
    expect(mergeTimeline([event({ kind: "prepared" })], [])).toHaveLength(1)
    expect(mergeTimeline([], [])).toEqual([])
  })

  it("labels and tones each entry; failures are loud, rebuilds are calm", () => {
    expect(
      eventItem(event({ kind: "simulated", simulationRef: "DEMO-SIM-X" })),
    ).toMatchObject({
      label: SIMULATED_LABEL,
      tone: "ok",
      detail: "DEMO-SIM-X",
    })
    expect(logItem(log({ kind: "simulation_failed" }))).toMatchObject({
      tone: "danger",
      source: "log",
      revision: null,
    })
    expect(
      logItem(log({ kind: "package_rebuilt", message: "Rebuilt." })),
    ).toMatchObject({ tone: "ok", detail: "Rebuilt." })
    expect(logItem(log({ kind: "package_rebuild_failed" })).tone).toBe("danger")
  })

  it("shows the reason of a retraction, and the simulated wording when it was simulated", () => {
    const plain = eventItem(
      event({ kind: "retracted", reason: "Wrong caption." }),
    )
    expect(plain).toMatchObject({
      label: RETRACTED_LABEL,
      detail: "Wrong caption.",
      tone: "warning",
    })
    const simulated = eventItem(
      event({
        kind: "retracted",
        reason: "Wrong channel.",
        details: { from: "simulated" },
      }),
    )
    expect(simulated.label).toBe(RETRACTED_SIMULATED_LABEL)
    expect(simulated.label).toContain("NOTHING WAS EVER PUBLISHED")
  })

  it("shortens request IDs to eight characters", () => {
    expect(shortId("aaaaaaaa-0000-4000-8000-000000000001")).toBe("aaaaaaaa")
    expect(shortId(null)).toBeNull()
    expect(eventItem(event({ kind: "prepared" })).shortRequestId).toBe(
      "aaaaaaaa",
    )
  })
})

describe("retraction rules", () => {
  it.each<[PublicationStatus, boolean]>([
    ["prepared", true],
    ["exported", true],
    ["simulated", true],
    ["needs_attention", false],
    ["retracted", false],
  ])("%s → retractable: %s", (status, allowed) => {
    expect(retractionRefusal(status) === null).toBe(allowed)
  })

  it("explains each refusal", () => {
    expect(retractionRefusal("retracted")).toMatch(/already retracted/)
    expect(retractionRefusal("needs_attention")).toMatch(/needs attention/)
  })

  it("accepts a plain reason of 1–500 characters and trims it", () => {
    expect(checkRetractionReason("  Wrong caption.  ")).toEqual({
      ok: true,
      reason: "Wrong caption.",
    })
    expect(
      checkRetractionReason("x".repeat(RETRACTION_REASON_MAX)),
    ).toMatchObject({ ok: true })
    // Characters, not bytes.
    expect(
      checkRetractionReason("é".repeat(RETRACTION_REASON_MAX)),
    ).toMatchObject({ ok: true })
  })

  it.each([
    ["empty", ""],
    ["blank", "   \n "],
    ["too long", "x".repeat(RETRACTION_REASON_MAX + 1)],
    ["an http link", "see https://example.test/x"],
    ["a www link", "see www.example.test"],
    ["a control character", "bad\u0007reason"],
    ["a number", 5],
    ["null", null],
  ])("refuses %s", (_name, value) => {
    expect(checkRetractionReason(value)).toMatchObject({ ok: false })
  })

  it("labels a retracted simulation differently from a retracted package", () => {
    expect(statusLabel({ status: "retracted", simulationRef: null })).toBe(
      RETRACTED_LABEL,
    )
    expect(
      statusLabel({ status: "retracted", simulationRef: "DEMO-SIM-1" }),
    ).toBe(RETRACTED_SIMULATED_LABEL)
    expect(
      statusLabel({ status: "simulated", simulationRef: "DEMO-SIM-1" }),
    ).toBe(SIMULATED_LABEL)
    expect(RETRACTED_SIMULATED_LABEL).toBe(
      "SIMULATED POST RETRACTED — NOTHING WAS EVER PUBLISHED",
    )
  })
})

describe("history query validation", () => {
  const parse = (q: string) => parseHistoryQuery(new URLSearchParams(q))

  it("no query means no filters and offset 0", () => {
    expect(parse("")).toEqual({ ok: true, filters: NO_FILTERS, offset: 0 })
  })

  it("accepts every filter together", () => {
    expect(
      parse(
        "status=retracted&channel=demo-tiktok&platform=tiktok&from=2026-12-01&to=2026-12-31&search=%20AFT-0007%20&offset=40",
      ),
    ).toEqual({
      ok: true,
      filters: {
        status: "retracted",
        channel: "demo-tiktok",
        platform: "tiktok",
        from: "2026-12-01",
        to: "2026-12-31",
        search: "AFT-0007",
      },
      offset: 40,
    })
  })

  it.each([
    "status=published",
    "channel=real-tiktok",
    "platform=twitter",
    "from=2026-02-30",
    "from=12/01/2026",
    "from=2026-12-31&to=2026-12-01",
    "offset=-1",
    "offset=10001",
    "offset=1.5",
    "bogus=1",
    "status=exported&status=prepared",
    `search=${"x".repeat(HISTORY_SEARCH_MAX + 1)}`,
    "search=a%00b",
  ])("rejects %s", (q) => {
    expect(parse(q)).toMatchObject({ ok: false })
  })

  it("allows a search of exactly the maximum length", () => {
    expect(parse(`search=${"x".repeat(HISTORY_SEARCH_MAX)}`)).toMatchObject({
      ok: true,
    })
  })
})

describe("filters live in the URL", () => {
  const parse = (q: string) => parseHistoryQuery(new URLSearchParams(q))

  it("no filters and page 1 is a clean URL", () => {
    expect(historyQueryString(NO_FILTERS, 0)).toBe("")
  })

  it("writes only what is set, and offset only past page 1", () => {
    expect(historyQueryString({ ...NO_FILTERS, status: "retracted" }, 0)).toBe(
      "?status=retracted",
    )
    expect(historyQueryString({ ...NO_FILTERS, search: "AFT 7" }, 20)).toBe(
      "?search=AFT+7&offset=20",
    )
  })

  it("round-trips every filter and the page through the parser", () => {
    const filters = {
      status: "retracted" as const,
      channel: "demo-tiktok",
      platform: "tiktok" as const,
      from: "2026-12-01",
      to: "2026-12-31",
      search: "a&b=c ?#",
    }
    const url = historyQueryString(filters, 40)
    expect(parse(url.slice(1))).toEqual({ ok: true, filters, offset: 40 })
  })

  it("Clear filters is the empty URL, which parses to no filters", () => {
    expect(parse(historyQueryString(NO_FILTERS, 0).slice(1))).toEqual({
      ok: true,
      filters: NO_FILTERS,
      offset: 0,
    })
  })
})

describe("Relay times use the owner's zone", () => {
  const iso = "2026-12-06T16:30:00.000Z"

  it("shows Tempo's format in the owner's zone, not UTC", () => {
    expect(relayTime(iso, "Asia/Manila")).toBe(
      "Mon, Dec 7, 2026, 00:30 (Asia/Manila)",
    )
    expect(relayTime(iso, "America/Los_Angeles")).toBe(
      "Sun, Dec 6, 2026, 08:30 (America/Los_Angeles)",
    )
    expect(relayTime(iso, "Asia/Manila")).not.toContain("UTC")
  })

  it("shows a placeholder until the zone is known", () => {
    expect(relayTime(iso, null)).toBe("…")
  })
})
