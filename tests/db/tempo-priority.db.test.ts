import { randomUUID } from "node:crypto"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"

import type pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  startFixtureSites,
  type FixtureSites,
} from "../../scripts/scout/fixture-sites"
import {
  planVera,
  seedVideos,
  settle,
  worker,
} from "../../scripts/vera/fixtures"
import { createScratchDatabase, type ScratchDatabase } from "./helpers"
import { CHECKLIST, type Checklist } from "@/lib/approvals/policy"
import type { TicketPlatform, TicketPriority } from "@/lib/tickets/types"
import { approvalEligibility, recordDecision } from "@/server/approvals/store"
import { journal } from "@/server/db/journal"
import { migrationsFolder, runMigrations } from "@/server/db/migrations"
import { createPool } from "@/server/db/pool"
import {
  createSchedule,
  getSchedule,
  saveTempoSettings,
  scheduleHistory,
} from "@/server/tempo/store"
import { createVeraHandler } from "@/server/vera/handler"

/**
 * Tempo preference conflicts and schedule priority (DV-007A Phase D).
 *
 * Documented rule (docs/tempo-scheduling.md, "Preference conflicts"): when
 * new preferences no longer fit, schedules outside the windows are listed,
 * and each over-capacity owner day keeps its highest-priority, then
 * earliest-created (then lowest id) schedules within the daily and
 * platform limits; the rest are listed. A schedule refused by a platform
 * limit or a window uses none of the day's capacity. Acknowledging marks
 * exactly the listed schedules Needs Attention (preferences_changed).
 *
 * Real PostgreSQL scratch database, real Pixel MP4s, real Vera reviews and
 * explicit human approvals; temporary media only.
 */

const NOW = Date.parse("2026-12-01T00:00:00Z")
const at = { now: () => new Date(NOW) }
const ZONE = "Asia/Manila"
const DAY_ONE = "2026-12-10" // a Thursday in Manila
const DAY_TWO = "2026-12-11"
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
const checklist = Object.fromEntries(
  Object.keys(CHECKLIST).map((k) => [k, true]),
) as Checklist
const commands = { ffmpeg: "ffmpeg", ffprobe: "ffprobe" }

let scratch: ScratchDatabase
let pool: pg.Pool
let sites: FixtureSites
let temp = ""
let root = ""
type Seed = Awaited<ReturnType<typeof seedVideos>>
let tiktok: Seed
let youtube: Seed
let version = 0

/** Schedule ids by role (see the table in beforeAll). */
const s: Record<
  | "normalFirst"
  | "low"
  | "high"
  | "youtubeNormal"
  | "normalLast"
  | "youtubeLow"
  | "otherDay",
  string
> = {} as never

const videoOf = (seed: Seed, i: number) =>
  seed.deliverables.find((d) => d.product_id === seed.products[i].productId)!
    .id as string

async function review(seed: Seed, ids: string[]) {
  const run = await planVera(
    pool,
    root,
    seed.ticketId,
    ids.map((deliverableId) => ({
      productId: seed.deliverables.find((d) => d.id === deliverableId)!
        .product_id as string,
      deliverableId,
    })),
  )
  const w = worker(pool, [
    createVeraHandler({ pool, dataRoot: root, commands }),
  ])
  try {
    expect(await settle(pool, run.runId)).toBe("completed")
  } finally {
    await w.stop()
  }
}

async function approve(id: string) {
  const live = await approvalEligibility(pool, id, root)
  await recordDecision(
    pool,
    id,
    {
      requestId: randomUUID(),
      expectedDecisionId: live.decision?.id ?? null,
      reviewId: live.review!.id,
      kind: "approved",
      notes: "",
      reason: "",
      checklist,
      revision: null,
    },
    root,
  )
}

async function schedule(
  id: string,
  localDate: string,
  localTime: string,
  priority: TicketPriority,
) {
  const live = await approvalEligibility(pool, id, root)
  const { schedule } = await createSchedule(
    pool,
    {
      requestId: randomUUID(),
      ticketId: live.candidate.ticketId,
      productId: live.candidate.productId,
      deliverableId: id,
      expectedDecisionId: live.decision!.id,
      platform: live.candidate.snapshot.ticket.platform as TicketPlatform,
      priority,
      localDate,
      localTime,
      timeZone: ZONE,
    },
    root,
    at,
  )
  return schedule.id
}

interface Preferences {
  dailyLimit: number
  platformLimits?: Partial<Record<TicketPlatform, number>>
  windows?: { days: number[]; start: string; end: string }[]
}
const settings = (p: Preferences) => ({
  ownerTimeZone: ZONE,
  platformLimits: {},
  windows: [],
  ...p,
})

/** Saves without acknowledgement: must be refused; returns schedule id → problem. */
async function listed(p: Preferences) {
  const error = await saveTempoSettings(pool, settings(p), version, at).then(
    () => null,
    (e: unknown) => e,
  )
  expect(error).toMatchObject({ status: 409, code: "preference-conflicts" })
  return Object.fromEntries(
    (error as { issues: { path: string; message: string }[] }).issues.map(
      (i) => [i.path.replace(/^schedules\./, ""), i.message.split(" on ")[0]],
    ),
  )
}

/** Everything a refused save must leave untouched. */
async function snapshot() {
  return (
    await pool.query(
      `SELECT (SELECT version FROM tempo_settings) AS version,
              (SELECT count(*)::int FROM tempo_schedule_events) AS events,
              (SELECT json_object_agg(id, revision::text || ':' || coalesce(invalidation_reason, '-')) FROM tempo_schedules) AS schedules`,
    )
  ).rows[0]
}

beforeAll(async () => {
  scratch = await createScratchDatabase("tempoprio")
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "deskverse-tempo-prio-"))
  root = path.join(temp, "data")
  await fs.mkdir(root)
  pool = createPool(scratch.config, { max: 12 })
  await runMigrations(pool, journal, migrationsFolder())
  sites = await startFixtureSites()
  tiktok = await seedVideos({
    pool,
    dataRoot: root,
    fixturePort: sites.port,
    count: 4,
  })
  youtube = await seedVideos({
    pool,
    dataRoot: root,
    fixturePort: sites.port,
    count: 3,
    platform: "youtube_shorts",
  })
  await review(
    tiktok,
    [0, 1, 2, 3].map((i) => videoOf(tiktok, i)),
  )
  await review(
    youtube,
    [0, 1, 2].map((i) => videoOf(youtube, i)),
  )
  for (const i of [0, 1, 2, 3]) await approve(videoOf(tiktok, i))
  for (const i of [0, 1, 2]) await approve(videoOf(youtube, i))

  version = (
    await saveTempoSettings(pool, settings({ dailyLimit: 10 }), null, at)
  ).settings.version

  // Created in this order (creation time breaks priority ties):
  //   DAY_ONE  10:00 TikTok  normal   normalFirst
  //            11:00 TikTok  low      low
  //            12:00 TikTok  high     high
  //            13:00 YouTube normal   youtubeNormal
  //            14:00 TikTok  normal   normalLast
  //            15:00 YouTube low      youtubeLow
  //   DAY_TWO  16:00 YouTube normal   otherDay (unrelated)
  s.normalFirst = await schedule(videoOf(tiktok, 0), DAY_ONE, "10:00", "normal")
  s.low = await schedule(videoOf(tiktok, 1), DAY_ONE, "11:00", "low")
  s.high = await schedule(videoOf(tiktok, 2), DAY_ONE, "12:00", "high")
  s.youtubeNormal = await schedule(
    videoOf(youtube, 0),
    DAY_ONE,
    "13:00",
    "normal",
  )
  s.normalLast = await schedule(videoOf(tiktok, 3), DAY_ONE, "14:00", "normal")
  s.youtubeLow = await schedule(videoOf(youtube, 1), DAY_ONE, "15:00", "low")
  s.otherDay = await schedule(videoOf(youtube, 2), DAY_TWO, "16:00", "normal")
}, 900_000)

afterAll(async () => {
  await pool?.end().catch(() => {})
  await sites?.close()
  await scratch?.drop()
  if (temp) await fs.rm(temp, { recursive: true, force: true })
})

describe("Tempo priority under reduced capacity (real PostgreSQL)", () => {
  it("keeps higher priority first, then the earliest created, when the daily limit drops", async () => {
    const before = await snapshot()
    expect(await listed({ dailyLimit: 2 })).toEqual({
      // Kept: high (created third) beats every normal and low schedule, and
      // normalFirst wins the tie among normals by being created first.
      [s.youtubeNormal]: "over_daily_limit",
      [s.normalLast]: "over_daily_limit",
      [s.low]: "over_daily_limit",
      [s.youtubeLow]: "over_daily_limit",
    })
    // The same input always gives the same answer.
    expect(await listed({ dailyLimit: 2 })).toEqual(
      await listed({ dailyLimit: 2 }),
    )
    // A refused save changes nothing at all.
    expect(await snapshot()).toEqual(before)
  })

  it("breaks equal-priority ties by creation time, not by time of day or platform", async () => {
    // Three normals compete for the one slot left after high: the first
    // created wins although youtubeNormal and normalLast are on other hours.
    expect(await listed({ dailyLimit: 2 })).not.toHaveProperty(s.normalFirst)
    expect(await listed({ dailyLimit: 3 })).toEqual({
      [s.normalLast]: "over_daily_limit",
      [s.low]: "over_daily_limit",
      [s.youtubeLow]: "over_daily_limit",
    })
  })

  it("never lets a schedule outside the windows use capacity", async () => {
    const before = await snapshot()
    expect(
      await listed({
        dailyLimit: 2,
        windows: [{ days: EVERY_DAY, start: "10:30", end: "23:00" }],
      }),
    ).toEqual({
      // normalFirst (10:00) is outside, so youtubeNormal takes the second slot.
      [s.normalFirst]: "outside_windows",
      [s.normalLast]: "over_daily_limit",
      [s.low]: "over_daily_limit",
      [s.youtubeLow]: "over_daily_limit",
    })
    expect(await snapshot()).toEqual(before)
  })

  it("applies platform limits in addition, without a refused platform using the day's total", async () => {
    expect(
      await listed({ dailyLimit: 4, platformLimits: { tiktok: 2 } }),
    ).toEqual({
      // TikTok keeps high and normalFirst; the third and fourth TikTok are
      // refused, and the low-priority YouTube video still fits the total.
      [s.normalLast]: "over_platform_limit",
      [s.low]: "over_platform_limit",
    })
  })

  it("marks exactly the listed schedules Needs Attention with immutable history when acknowledged", async () => {
    const prefs = settings({ dailyLimit: 4, platformLimits: { tiktok: 2 } })
    const kept = [
      s.high,
      s.normalFirst,
      s.youtubeNormal,
      s.youtubeLow,
      s.otherDay,
    ]
    const before = new Map(
      await Promise.all(
        [...kept, s.normalLast, s.low].map(
          async (id) =>
            [
              id,
              {
                revision: (await getSchedule(pool, id, at)).revision,
                events: (await scheduleHistory(pool, id)).length,
              },
            ] as const,
        ),
      ),
    )

    const saved = await saveTempoSettings(pool, prefs, version, {
      ...at,
      acknowledgeConflicts: true,
    })
    expect(saved.settings.version).toBe(version + 1)
    version = saved.settings.version
    expect([...saved.invalidated].sort()).toEqual([s.normalLast, s.low].sort())
    expect(saved.conflicts).toHaveLength(2)

    for (const id of [s.normalLast, s.low]) {
      const record = await getSchedule(pool, id, at)
      expect(record).toMatchObject({
        status: "scheduled",
        state: "needs_attention",
        invalidationReason: "preferences_changed",
        revision: before.get(id)!.revision + 1,
      })
      const history = await scheduleHistory(pool, id)
      expect(history).toHaveLength(before.get(id)!.events + 1)
      expect(history.at(-1)).toMatchObject({
        kind: "invalidated",
        reason: "preferences_changed",
        revision: record.revision,
        details: { source: "tempo_settings", settingsVersion: version },
      })
    }
    // Unrelated and kept schedules are untouched.
    for (const id of kept) {
      const record = await getSchedule(pool, id, at)
      expect(record).toMatchObject({
        state: "scheduled",
        invalidationReason: null,
        revision: before.get(id)!.revision,
      })
      expect(await scheduleHistory(pool, id)).toHaveLength(
        before.get(id)!.events,
      )
    }

    // The schedules still valid on the day respect both limits.
    const valid = (
      await pool.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE platform = 'tiktok')::int AS tiktok
           FROM tempo_schedules WHERE status = 'scheduled' AND invalidated_at IS NULL AND quota_date = $1`,
        [DAY_ONE],
      )
    ).rows[0]
    expect(valid).toEqual({ total: 4, tiktok: 2 })

    // History can't be rewritten or removed, even directly in PostgreSQL.
    const [event] = (await scheduleHistory(pool, s.low)).slice(-1)
    await expect(
      pool.query(
        "UPDATE tempo_schedule_events SET reason = 'approval_changed' WHERE id = $1",
        [event.id],
      ),
    ).rejects.toThrow()
    await expect(
      pool.query("DELETE FROM tempo_schedule_events WHERE id = $1", [event.id]),
    ).rejects.toThrow()
    expect(await scheduleHistory(pool, s.low)).toHaveLength(
      before.get(s.low)!.events + 1,
    )
  })

  it("lists already-marked schedules again but never marks them twice", async () => {
    const prefs = { dailyLimit: 4, platformLimits: { tiktok: 2 } }
    // Without acknowledgement the same preferences are still refused.
    expect(await listed(prefs)).toEqual({
      [s.normalLast]: "over_platform_limit",
      [s.low]: "over_platform_limit",
    })
    const events = (await snapshot()).events
    const again = await saveTempoSettings(pool, settings(prefs), version, {
      ...at,
      acknowledgeConflicts: true,
    })
    version = again.settings.version
    expect(again.invalidated).toEqual([])
    expect(again.conflicts.every((c) => c.alreadyNeedsAttention === true)).toBe(
      true,
    )
    expect((await snapshot()).events).toBe(events)
  })

  it("lists nothing once the preferences fit again, and leaves the marks in place", async () => {
    const before = await snapshot()
    const loose = await saveTempoSettings(
      pool,
      settings({ dailyLimit: 10 }),
      version,
      at,
    )
    version = loose.settings.version
    expect(loose.conflicts).toEqual([])
    expect(loose.invalidated).toEqual([])
    const after = await snapshot()
    expect(after.events).toBe(before.events)
    expect(after.schedules).toEqual(before.schedules)
    // Loosening preferences doesn't reactivate a schedule: only an explicit
    // reconfirmation (or reschedule after reconfirming) does.
    expect((await getSchedule(pool, s.low, at)).state).toBe("needs_attention")
  })
})
