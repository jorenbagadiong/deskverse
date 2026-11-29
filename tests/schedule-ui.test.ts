import { describe, expect, it } from "vitest"

import {
  ApiError,
  blockers,
  errorText,
  formatInZone,
  monthGrid,
  monthRange,
  RequestIds,
  shiftMonth,
} from "@/lib/tempo/ui"

describe("Tempo UI helpers", () => {
  it("builds Sunday-first month grids with neighbouring days", () => {
    const weeks = monthGrid("2027-02") // Feb 1 2027 is a Monday
    expect(weeks[0][0]).toEqual({ date: "2027-01-31", inMonth: false })
    expect(weeks[0][1]).toEqual({ date: "2027-02-01", inMonth: true })
    expect(weeks.every((w) => w.length === 7)).toBe(true)
    expect(weeks.flat().filter((d) => d.inMonth)).toHaveLength(28)
    expect(monthGrid("2026-11")[0][0].date).toBe("2026-11-01") // starts on a Sunday
  })

  it("moves between months and gives inclusive owner-day ranges", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01")
    expect(shiftMonth("2027-01", -1)).toBe("2026-12")
    expect(monthRange("2028-02")).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    })
  })

  it("formats instants in the given zone, not the machine's", () => {
    expect(formatInZone("2027-01-05T02:00:00.000Z", "Asia/Manila")).toBe(
      "Tue, Jan 5, 2027, 10:00",
    )
    expect(formatInZone("2027-01-05T02:00:00.000Z", "America/New_York")).toBe(
      "Mon, Jan 4, 2027, 21:00",
    )
  })

  it("keeps one request ID per operation and payload until it settles", () => {
    let n = 0
    const ids = new RequestIds(() => `id-${++n}`)
    const a = ids.for({ path: "/api/schedule", body: { localTime: "10:00" } })
    expect(
      ids.for({ path: "/api/schedule", body: { localTime: "10:00" } }),
    ).toBe(a) // identical retry
    const b = ids.for({ path: "/api/schedule", body: { localTime: "11:00" } }) // changed action
    expect(b).not.toBe(a)
    ids.settle()
    expect(
      ids.for({ path: "/api/schedule", body: { localTime: "11:00" } }),
    ).not.toBe(b) // new action after a definite answer
  })

  it("explains failures without leaking internals", () => {
    expect(errorText(new ApiError(0, "network", "x"))).toMatch(
      /may or may not have been saved.*can't create a duplicate/,
    )
    expect(errorText(new ApiError(403, "forbidden", "x"))).toMatch(
      /this computer/,
    )
    expect(
      errorText(
        new ApiError(
          409,
          "day-full",
          "That day already has 1 of 1 scheduled videos.",
        ),
      ),
    ).toMatch(/1 of 1/)
    expect(errorText(new Error("SELECT secret"))).not.toMatch(/SELECT/)
  })

  it("derives eligibility blockers from the live server response only", () => {
    const base = {
      eligibility: { eligible: false, reasons: [] as string[] },
      review: { id: "r2" },
    }
    expect(
      blockers({
        ...base,
        eligibility: { eligible: true, reasons: [] },
        decision: { kind: "approved", review_id: "r2" },
      }),
    ).toEqual([])
    expect(
      blockers({
        ...base,
        decision: { kind: "withdrawn", review_id: "r2" },
      }).map((b) => b.label),
    ).toEqual(["Approval withdrawn"])
    expect(
      blockers({
        ...base,
        decision: { kind: "approved", review_id: "r1" },
      }).map((b) => b.label),
    ).toEqual(["New Vera review"])
    expect(blockers({ ...base, decision: null }).map((b) => b.label)).toEqual([
      "Not approved",
    ])
    expect(
      blockers({
        ...base,
        eligibility: {
          eligible: false,
          reasons: [
            "media_integrity",
            "rights",
            "inputs_changed",
            "superseded",
          ],
        },
        decision: { kind: "approved", review_id: "r2" },
      }).map((b) => b.label),
    ).toEqual([
      "MP4 missing or its checksum differs",
      "Commercial media rights missing",
      "Product or ticket inputs changed",
      "A newer Pixel version exists",
    ])
  })
})
