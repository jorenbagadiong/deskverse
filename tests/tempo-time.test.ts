import { describe, expect, it } from "vitest"

import {
  chooseInstant,
  deriveState,
  insideWindows,
  parseSettings,
  parseWindows,
  placeInstant,
  quotaProblem,
  suggestSlots,
} from "@/lib/tempo/rules"
import {
  isValidTimeZone,
  localDateOf,
  localTimeOf,
  offsetMinutes,
  resolveLocalTime,
} from "@/lib/tempo/time"

const at = (iso: string) => Date.parse(iso)

describe("Tempo time zones (IANA, deterministic)", () => {
  it("accepts only real IANA zones", () => {
    for (const zone of ["Asia/Manila", "UTC", "America/New_York"])
      expect(isValidTimeZone(zone)).toBe(true)
    for (const zone of ["Mars/Olympus", "", "GMT+8 ", 8, null])
      expect(isValidTimeZone(zone)).toBe(false)
  })

  it("resolves Asia/Manila (UTC+8, no DST) and UTC uniquely", () => {
    expect(resolveLocalTime("2026-12-01", "09:00", "Asia/Manila")).toEqual({
      kind: "unique",
      instant: at("2026-12-01T01:00:00Z"),
      offsetMinutes: 480,
    })
    expect(resolveLocalTime("2026-12-01", "09:00", "UTC")).toEqual({
      kind: "unique",
      instant: at("2026-12-01T09:00:00Z"),
      offsetMinutes: 0,
    })
  })

  it("refuses the America/New_York spring-forward gap (2026-03-08 02:00–02:59)", () => {
    expect(resolveLocalTime("2026-03-08", "02:30", "America/New_York")).toEqual(
      {
        kind: "nonexistent",
      },
    )
    expect(
      chooseInstant({
        localDate: "2026-03-08",
        localTime: "02:30",
        timeZone: "America/New_York",
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringMatching(/doesn't exist/),
    })
    // Either side of the gap is fine.
    expect(
      resolveLocalTime("2026-03-08", "01:59", "America/New_York"),
    ).toMatchObject({
      kind: "unique",
      offsetMinutes: -300,
    })
    expect(
      resolveLocalTime("2026-03-08", "03:00", "America/New_York"),
    ).toMatchObject({
      kind: "unique",
      instant: at("2026-03-08T07:00:00Z"),
      offsetMinutes: -240,
    })
  })

  it("reports both instants for the fall-back overlap and requires an explicit choice", () => {
    const r = resolveLocalTime("2026-11-01", "01:30", "America/New_York")
    expect(r).toEqual({
      kind: "ambiguous",
      candidates: [
        { instant: at("2026-11-01T05:30:00Z"), offsetMinutes: -240 },
        { instant: at("2026-11-01T06:30:00Z"), offsetMinutes: -300 },
      ],
    })
    const base = {
      localDate: "2026-11-01",
      localTime: "01:30",
      timeZone: "America/New_York",
    }
    expect(chooseInstant(base)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/happens twice.*-240 or -300/),
    })
    expect(chooseInstant({ ...base, offsetMinutes: -300 })).toMatchObject({
      ok: true,
      value: { instant: at("2026-11-01T06:30:00Z"), offsetMinutes: -300 },
    })
    expect(chooseInstant({ ...base, offsetMinutes: 60 })).toMatchObject({
      ok: false,
    })
  })

  it("rejects a wrong explicit offset for an unambiguous time", () => {
    expect(
      chooseInstant({
        localDate: "2026-12-01",
        localTime: "09:00",
        timeZone: "Asia/Manila",
        offsetMinutes: 0,
      }),
    ).toMatchObject({ ok: false })
  })

  it("rejects impossible dates and times", () => {
    for (const [d, t] of [
      ["2026-02-30", "10:00"],
      ["2026-13-01", "10:00"],
      ["2026-12-01", "24:00"],
      ["2026-12-01", "9:00"],
      ["20261201", "10:00"],
    ])
      expect(resolveLocalTime(d, t, "UTC")).toEqual({ kind: "invalid" })
  })

  it("computes local day boundaries per zone, not per machine", () => {
    const instant = at("2026-11-27T16:30:00Z")
    expect(localDateOf(instant, "Asia/Manila")).toBe("2026-11-28")
    expect(localTimeOf(instant, "Asia/Manila")).toBe("00:30")
    expect(localDateOf(instant, "UTC")).toBe("2026-11-27")
    expect(localDateOf(instant, "America/New_York")).toBe("2026-11-27")
    expect(localDateOf(at("2026-11-28T04:59:00Z"), "America/New_York")).toBe(
      "2026-11-27",
    )
    expect(localDateOf(at("2026-11-28T05:00:00Z"), "America/New_York")).toBe(
      "2026-11-28",
    )
    expect(offsetMinutes(at("2026-07-01T00:00:00Z"), "America/New_York")).toBe(
      -240,
    )
    expect(offsetMinutes(at("2026-12-01T00:00:00Z"), "America/New_York")).toBe(
      -300,
    )
  })
})

describe("Tempo rules", () => {
  const now = at("2026-11-28T00:00:00Z")
  const manila = { ownerTimeZone: "Asia/Manila", windows: [] }

  it("parses settings with a default global limit of one", () => {
    expect(parseSettings({ ownerTimeZone: "Asia/Manila" })).toEqual({
      ok: true,
      value: {
        ownerTimeZone: "Asia/Manila",
        dailyLimit: 1,
        platformLimits: {},
        windows: [],
      },
    })
    for (const bad of [
      { ownerTimeZone: "Nowhere/City" },
      { ownerTimeZone: "UTC", dailyLimit: 0 },
      { ownerTimeZone: "UTC", dailyLimit: 11 },
      { ownerTimeZone: "UTC", dailyLimit: 2, platformLimits: { tiktok: 3 } },
      { ownerTimeZone: "UTC", platformLimits: { myspace: 1 } },
      { ownerTimeZone: "UTC", extra: true },
    ])
      expect(parseSettings(bad).ok).toBe(false)
  })

  it("validates publishing windows (no overnight windows, end exclusive)", () => {
    expect(
      parseWindows([{ days: [5, 1], start: "18:00", end: "24:00" }]),
    ).toEqual({
      ok: true,
      value: [{ days: [1, 5], start: "18:00", end: "24:00" }],
    })
    for (const bad of [
      [{ days: [1], start: "22:00", end: "02:00" }],
      [{ days: [], start: "10:00", end: "11:00" }],
      [{ days: [7], start: "10:00", end: "11:00" }],
      [{ days: [1, 1], start: "10:00", end: "11:00" }],
      [{ days: [1], start: "24:00", end: "24:00" }],
    ])
      expect(parseWindows(bad).ok).toBe(false)
  })

  it("evaluates windows in the owner zone, whatever zone the time was entered in", () => {
    // Fridays 18:00–21:00 in Manila. 2026-12-04 is a Friday.
    const windows = [{ days: [5], start: "18:00", end: "21:00" }]
    const friday1900Manila = at("2026-12-04T11:00:00Z")
    expect(insideWindows(friday1900Manila, "Asia/Manila", windows)).toBe(true)
    expect(
      insideWindows(at("2026-12-04T13:00:00Z"), "Asia/Manila", windows),
    ).toBe(false) // 21:00 exclusive
    expect(
      insideWindows(at("2026-12-04T10:00:00Z"), "Asia/Manila", windows),
    ).toBe(true) // 18:00 inclusive
    // The same instant entered as New York time (06:00 Friday there) is still inside.
    const fromNy = chooseInstant({
      localDate: "2026-12-04",
      localTime: "06:00",
      timeZone: "America/New_York",
    })
    expect(fromNy.ok && fromNy.value.instant).toBe(friday1900Manila)
    expect(
      placeInstant(
        friday1900Manila,
        { ownerTimeZone: "Asia/Manila", windows },
        now,
      ).ok,
    ).toBe(true)
  })

  it("assigns the quota day in the owner zone, so display zones can't bypass the daily limit", () => {
    // 23:30 on Dec 1 in New York and 12:30 on Dec 2 in Manila are the same owner day.
    const ny = chooseInstant({
      localDate: "2026-12-01",
      localTime: "23:30",
      timeZone: "America/New_York",
    })
    const mnl = chooseInstant({
      localDate: "2026-12-02",
      localTime: "12:30",
      timeZone: "Asia/Manila",
    })
    if (!ny.ok || !mnl.ok) throw new Error("fixture")
    const a = placeInstant(ny.value.instant, manila, now)
    const b = placeInstant(mnl.value.instant, manila, now)
    expect(a).toEqual({
      ok: true,
      value: { instant: ny.value.instant, quotaDate: "2026-12-02" },
    })
    expect(b.ok && b.value.quotaDate).toBe("2026-12-02")
  })

  it("refuses past and far-future times", () => {
    expect(placeInstant(now, manila, now)).toMatchObject({ ok: false })
    expect(placeInstant(now + 367 * 86_400_000, manila, now)).toMatchObject({
      ok: false,
    })
  })

  it("applies global and per-platform caps", () => {
    const settings = { dailyLimit: 2, platformLimits: { tiktok: 1 } }
    expect(
      quotaProblem(settings, "tiktok", { total: 0, platform: 0 }),
    ).toBeNull()
    expect(quotaProblem(settings, "tiktok", { total: 1, platform: 1 })).toMatch(
      /platform/,
    )
    expect(
      quotaProblem(settings, "youtube_shorts", { total: 1, platform: 0 }),
    ).toBeNull()
    expect(
      quotaProblem(settings, "youtube_shorts", { total: 2, platform: 0 }),
    ).toMatch(/2 of 2/)
    expect(
      quotaProblem({ dailyLimit: 1, platformLimits: {} }, "other", {
        total: 1,
        platform: 0,
      }),
    ).toMatch(/1 of 1/)
  })

  it("derives states; due is never published", () => {
    const t = at("2026-12-01T00:00:00Z")
    expect(
      deriveState(
        { status: "scheduled", invalidatedAt: null, scheduledAt: t },
        t - 1,
      ),
    ).toBe("scheduled")
    expect(
      deriveState(
        { status: "scheduled", invalidatedAt: null, scheduledAt: t },
        t,
      ),
    ).toBe("due")
    expect(
      deriveState(
        { status: "scheduled", invalidatedAt: new Date(), scheduledAt: t },
        t + 1,
      ),
    ).toBe("needs_attention")
    expect(
      deriveState(
        { status: "cancelled", invalidatedAt: null, scheduledAt: t },
        t,
      ),
    ).toBe("cancelled")
    expect(
      deriveState(
        { status: "superseded", invalidatedAt: new Date(), scheduledAt: t },
        t,
      ),
    ).toBe("superseded")
  })
})

describe("Tempo slot suggestions", () => {
  const now = Date.parse("2026-12-01T00:00:00Z") // 08:00 Manila
  const base = {
    settings: {
      ownerTimeZone: "Asia/Manila",
      windows: [],
      dailyLimit: 1,
      platformLimits: {},
    },
    platform: "tiktok" as const,
    usage: new Map(),
    after: now,
    now,
    count: 3,
  }

  it("is deterministic and earliest-first, one per owner day", () => {
    const a = suggestSlots(base)
    expect(a).toEqual(suggestSlots(base))
    expect(a.map((s) => s.quotaDate)).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
    ])
    expect(a[0]).toMatchObject({
      scheduledAt: "2026-12-01T01:00:00.000Z",
      ownerLocalTime: "09:00",
      remainingForDay: 1,
    })
  })

  it("skips full days and respects platform caps in addition to the global limit", () => {
    const usage = new Map([
      ["2026-12-01", { total: 1, platforms: { youtube_shorts: 1 } }],
      ["2026-12-02", { total: 1, platforms: { tiktok: 1 } }],
    ])
    const s = suggestSlots({
      ...base,
      usage,
      settings: {
        ...base.settings,
        dailyLimit: 2,
        platformLimits: { tiktok: 1 },
      },
    })
    expect(s.map((x) => [x.quotaDate, x.remainingForDay])).toEqual([
      ["2026-12-01", 1],
      ["2026-12-03", 1],
      ["2026-12-04", 1],
    ])
  })

  it("uses window starts in the owner zone and skips DST gaps", () => {
    const windows = [{ days: [0], start: "02:30", end: "04:00" }] // Sundays
    const s = suggestSlots({
      ...base,
      now: Date.parse("2027-03-01T00:00:00Z"),
      after: Date.parse("2027-03-01T00:00:00Z"),
      count: 2,
      settings: {
        ...base.settings,
        ownerTimeZone: "America/New_York",
        windows,
      },
    })
    // 2027-03-14 02:30 doesn't exist in New York; that Sunday is skipped.
    expect(s.map((x) => x.quotaDate)).toEqual(["2027-03-07", "2027-03-21"])
  })
})
