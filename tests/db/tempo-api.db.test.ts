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
import {
  createScratchDatabase,
  databaseUrl,
  type ScratchDatabase,
} from "./helpers"
import { POST as cancelRoute } from "@/app/api/schedule/[scheduleId]/cancel/route"
import { POST as reconfirmRoute } from "@/app/api/schedule/[scheduleId]/reconfirm/route"
import { POST as rescheduleRoute } from "@/app/api/schedule/[scheduleId]/reschedule/route"
import { GET as detailRoute } from "@/app/api/schedule/[scheduleId]/route"
import { POST as verifyRoute } from "@/app/api/schedule/[scheduleId]/verify/route"
import { POST as bulkRoute } from "@/app/api/schedule/bulk/route"
import {
  GET as getPreferences,
  PUT as putPreferences,
} from "@/app/api/schedule/preferences/route"
import { POST as previewRoute } from "@/app/api/schedule/preview/route"
import { GET as listRoute, POST as createRoute } from "@/app/api/schedule/route"
import { CHECKLIST, type Checklist } from "@/lib/approvals/policy"
import { localDateOf, offsetMinutes } from "@/lib/tempo/time"
import { approvalEligibility, recordDecision } from "@/server/approvals/store"
import { getPool } from "@/server/db/client"
import { journal } from "@/server/db/journal"
import { migrationsFolder, runMigrations } from "@/server/db/migrations"
import { createPool } from "@/server/db/pool"
import { createVeraHandler } from "@/server/vera/handler"

/**
 * Tempo scheduling APIs (DV-007A Phase B) through the real route handlers,
 * local guards included, on a scratch database, real Pixel MP4s, real Vera
 * reviews and explicit human approvals. Times are relative to the real
 * clock because the routes use it; DST transitions are found, not assumed.
 */

const LOCAL = "http://127.0.0.1:3000"
const DAY = 86_400_000
const checklist = Object.fromEntries(
  Object.keys(CHECKLIST).map((k) => [k, true]),
) as Checklist

let scratch: ScratchDatabase
let pool: pg.Pool
let sites: FixtureSites
let temp = ""
let root = ""
type Seed = Awaited<ReturnType<typeof seedVideos>>
let A: Seed
let B: Seed
const saved = { ...process.env }

const day = (n: number) => localDateOf(Date.now() + n * DAY, "Asia/Manila")

function req(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(`${LOCAL}${url}`, {
    method,
    headers: {
      host: "127.0.0.1:3000",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}
const ctx = (scheduleId: string) =>
  ({ params: Promise.resolve({ scheduleId }) }) as never
type Handler = (r: Request, c: never) => Promise<Response>
async function call(handler: Handler, request: Request, context?: never) {
  const response = await handler(request, context as never)
  const text = await response.text()
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    text,
  }
}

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
    createVeraHandler({
      pool,
      dataRoot: root,
      commands: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    }),
  ])
  try {
    expect(await settle(pool, run.runId)).toBe("completed")
  } finally {
    await w.stop()
  }
}

async function decide(id: string, kind: "approved" | "withdrawn") {
  const live = await approvalEligibility(pool, id, root)
  return (
    await recordDecision(
      pool,
      id,
      {
        requestId: randomUUID(),
        expectedDecisionId: live.decision?.id ?? null,
        reviewId:
          kind === "withdrawn" ? live.decision!.review_id : live.review!.id,
        kind,
        notes: "",
        reason: kind === "approved" ? "" : "API test",
        checklist: kind === "approved" ? checklist : null,
        revision: null,
      },
      root,
    )
  ).decision
}

async function body(
  id: string,
  localDate: string,
  localTime: string,
  extra: Record<string, unknown> = {},
) {
  const live = await approvalEligibility(pool, id, root)
  return {
    requestId: randomUUID(),
    ticketId: live.candidate.ticketId,
    productId: live.candidate.productId,
    deliverableId: id,
    expectedDecisionId: live.decision?.id ?? randomUUID(),
    platform: live.candidate.snapshot.ticket.platform,
    localDate,
    localTime,
    timeZone: "Asia/Manila",
    ...extra,
  }
}

const create = async (b: Record<string, unknown>) =>
  call(createRoute as Handler, req("POST", "/api/schedule", b))
const detail = async (id: string) =>
  call(detailRoute as Handler, req("GET", `/api/schedule/${id}`), ctx(id))
const counts = async () =>
  (
    await pool.query(
      "SELECT (SELECT count(*) FROM tempo_schedules)::int AS s, (SELECT count(*) FROM tempo_schedule_events)::int AS e, (SELECT version FROM tempo_settings) AS v",
    )
  ).rows[0]

/**
 * The next America/New_York date whose UTC offset changes in the given
 * direction. Offsets are compared at 17:00 UTC (12:00 or 13:00 in New York,
 * after the 02:00 switch), so the transition day itself is found.
 */
function nextTransition(direction: "forward" | "back") {
  const today = new Date()
  for (let i = 1; i < 366; i++) {
    const t = Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate() + i,
      17,
    )
    const before = offsetMinutes(t - DAY, "America/New_York")
    const after = offsetMinutes(t, "America/New_York")
    if (direction === "forward" ? after > before : after < before)
      return new Date(t).toISOString().slice(0, 10)
  }
  throw new Error("no DST transition within a year")
}

beforeAll(async () => {
  scratch = await createScratchDatabase("tempoapi")
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "deskverse-tempo-api-"))
  root = path.join(temp, "data")
  await fs.mkdir(root)
  pool = createPool(scratch.config, { max: 10 })
  await runMigrations(pool, journal, migrationsFolder())
  sites = await startFixtureSites()
  A = await seedVideos({
    pool,
    dataRoot: root,
    fixturePort: sites.port,
    count: 3,
  })
  B = await seedVideos({
    pool,
    dataRoot: root,
    fixturePort: sites.port,
    count: 1,
    platform: "youtube_shorts",
  })
  await review(
    A,
    [0, 1, 2].map((i) => videoOf(A, i)),
  )
  await review(B, [videoOf(B, 0)])
  for (const id of [videoOf(A, 0), videoOf(A, 1), videoOf(B, 0)])
    await decide(id, "approved")
  // The routes use the app's own pool and data folder: point them at the scratch database only.
  process.env.DATABASE_URL = databaseUrl(scratch.config)
  process.env.DESKVERSE_DATA_DIR = root
}, 900_000)

afterAll(async () => {
  await getPool()
    .end()
    .catch(() => {})
  process.env = saved
  await pool?.end()
  await sites?.close()
  await scratch?.drop()
  if (temp) await fs.rm(temp, { recursive: true, force: true })
})

describe("Tempo scheduling API (route handlers, real PostgreSQL)", () => {
  it("guards every route with the local-only checks", async () => {
    const foreign = {
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    }
    expect(
      (
        await call(
          listRoute as Handler,
          req("GET", "/api/schedule", undefined, foreign),
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await call(
          createRoute as Handler,
          req("POST", "/api/schedule", {}, foreign),
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await call(
          putPreferences as Handler,
          req("PUT", "/api/schedule/preferences", {}, { host: "evil.example" }),
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await call(
          previewRoute as Handler,
          req("POST", "/api/schedule/preview", {}, foreign),
        )
      ).status,
    ).toBe(403)
  })

  it("reads and saves structured preferences with optimistic versions", async () => {
    // Not configured yet is a normal state, not an error.
    expect(
      await call(
        getPreferences as Handler,
        req("GET", "/api/schedule/preferences"),
      ),
    ).toMatchObject({ status: 200, body: { settings: null } })
    // Nothing can be scheduled before the owner chooses a time zone.
    expect(
      (await create(await body(videoOf(A, 0), day(10), "10:00"))).body.error,
    ).toBe("tempo-unconfigured")
    expect(
      (
        await call(
          putPreferences as Handler,
          req("PUT", "/api/schedule/preferences", {
            expectedVersion: null,
            ownerTimeZone: "Asia/Manila",
            extra: 1,
          }),
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await call(
          putPreferences as Handler,
          req("PUT", "/api/schedule/preferences", {
            expectedVersion: null,
            ownerTimeZone: "Moon/Base",
          }),
        )
      ).status,
    ).toBe(400)
    const saved = await call(
      putPreferences as Handler,
      req("PUT", "/api/schedule/preferences", {
        expectedVersion: null,
        ownerTimeZone: "Asia/Manila",
      }),
    )
    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({
      settings: {
        ownerTimeZone: "Asia/Manila",
        dailyLimit: 1,
        platformLimits: {},
        windows: [],
        version: 1,
      },
      conflicts: [],
      invalidated: [],
    })
    const stale = await call(
      putPreferences as Handler,
      req("PUT", "/api/schedule/preferences", {
        expectedVersion: null,
        ownerTimeZone: "Asia/Manila",
      }),
    )
    expect(stale).toMatchObject({
      status: 409,
      body: { error: "stale-settings" },
    })
    expect(
      (
        await call(
          getPreferences as Handler,
          req("GET", "/api/schedule/preferences"),
        )
      ).body.settings.version,
    ).toBe(1)
  })

  it("previews availability without writing, deterministically", async () => {
    const before = await counts()
    const input = { ...(await body(videoOf(A, 0), day(10), "10:00")) }
    const { requestId: _r, expectedDecisionId: _e, ...preview } = input
    void _r
    void _e
    const first = await call(
      previewRoute as Handler,
      req("POST", "/api/schedule/preview", { ...preview, count: 3 }),
    )
    const second = await call(
      previewRoute as Handler,
      req("POST", "/api/schedule/preview", { ...preview, count: 3 }),
    )
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({
      readOnly: true,
      platform: "tiktok",
      eligibility: { eligible: true, reasons: [], activeScheduleId: null },
      requested: { ok: true, problem: null, quotaDate: day(10) },
    })
    expect(first.body.suggestions).toHaveLength(3)
    expect(second.body.suggestions).toEqual(first.body.suggestions)
    expect(
      first.body.suggestions.map((s: { quotaDate: string }) => s.quotaDate),
    ).toEqual([day(10), day(11), day(12)])
    expect(await counts()).toEqual(before)
    // A client-supplied eligibility flag is an unknown field, not a shortcut.
    expect(
      (
        await call(
          previewRoute as Handler,
          req("POST", "/api/schedule/preview", { ...preview, eligible: true }),
        )
      ).status,
    ).toBe(400)
  })

  it("creates, replays and refuses changed payloads, misuse and ineligible videos", async () => {
    const b = await body(videoOf(A, 0), day(10), "10:00")
    const created = await create(b)
    expect(created.status).toBe(201)
    expect(created.body.schedule).toMatchObject({
      deliverableId: videoOf(A, 0),
      state: "scheduled",
      revision: 1,
      quotaDate: day(10),
    })
    const replay = await create(b)
    expect(replay.status).toBe(200)
    expect(replay.body).toMatchObject({
      replayed: true,
      schedule: { id: created.body.schedule.id },
      event: { id: created.body.event.id },
    })
    expect(await create({ ...b, localTime: "11:00" })).toMatchObject({
      status: 409,
      body: { error: "request-reused" },
    })
    expect((await create({ ...b, requestId: "not-a-uuid" })).status).toBe(400)
    expect(
      (await create({ ...b, requestId: randomUUID(), eligible: true })).status,
    ).toBe(400)
    // Cross-ticket and cross-product misuse.
    expect(
      (
        await create({
          ...(await body(videoOf(A, 1), day(20), "10:00")),
          ticketId: B.ticketId,
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await create({
          ...(await body(videoOf(A, 1), day(20), "10:00")),
          productId: A.products[0].productId,
        })
      ).status,
    ).toBe(404)
    // A3 has a Vera review but no human approval.
    expect(
      await create(await body(videoOf(A, 2), day(20), "10:00")),
    ).toMatchObject({ status: 409, body: { error: "not-eligible" } })
    // Wrong platform for the approved video.
    expect(
      (
        await create({
          ...(await body(videoOf(A, 1), day(20), "10:00")),
          platform: "youtube_shorts",
        })
      ).status,
    ).toBe(400)
    // Duplicate active schedule for the same video.
    expect(
      await create(await body(videoOf(A, 0), day(21), "10:00")),
    ).toMatchObject({ status: 409, body: { error: "already-scheduled" } })
  })

  it("lists with filters and returns detail with history", async () => {
    const list = await call(
      listRoute as Handler,
      req("GET", "/api/schedule?state=scheduled&platform=tiktok"),
    )
    expect(list.status).toBe(200)
    expect(list.body.items).toHaveLength(1)
    expect(list.body.hasMore).toBe(false)
    expect(
      (
        await call(
          listRoute as Handler,
          req("GET", "/api/schedule?platform=youtube_shorts"),
        )
      ).body.items,
    ).toEqual([])
    expect(
      (
        await call(
          listRoute as Handler,
          req("GET", `/api/schedule?from=${day(11)}`),
        )
      ).body.items,
    ).toEqual([])
    for (const bad of [
      "state=published",
      "platform=myspace",
      "from=2027-02-30",
      "ticketId=x",
      "offset=-1",
      "unknown=1",
      "state=due&state=due",
    ])
      expect(
        (await call(listRoute as Handler, req("GET", `/api/schedule?${bad}`)))
          .status,
        bad,
      ).toBe(400)
    const id = list.body.items[0].id
    const d = await detail(id)
    expect(d.status).toBe(200)
    expect(d.body.history.map((e: { kind: string }) => e.kind)).toEqual([
      "created",
    ])
    expect((await detail(randomUUID())).status).toBe(404)
    expect((await detail("../etc")).status).toBe(404)
  })

  it("applies the global limit across platforms, and platform limits in addition", async () => {
    // Limit 1 per owner day across all platforms: B1 (YouTube) can't share A1's (TikTok) day.
    expect(
      await create(await body(videoOf(B, 0), day(10), "15:00")),
    ).toMatchObject({ status: 409, body: { error: "day-full" } })
    await call(
      putPreferences as Handler,
      req("PUT", "/api/schedule/preferences", {
        expectedVersion: 1,
        ownerTimeZone: "Asia/Manila",
        dailyLimit: 2,
        platformLimits: { tiktok: 1 },
      }),
    )
    // Global 2 now, but TikTok is capped at 1: A2 still can't join A1's day; B1 can.
    expect(
      await create(await body(videoOf(A, 1), day(10), "16:00")),
    ).toMatchObject({ status: 409, body: { error: "day-full" } })
    expect(
      (await create(await body(videoOf(B, 0), day(10), "15:00"))).status,
    ).toBe(201)
  })

  it("lets only one of two concurrent requests take the final slot", async () => {
    // Day 11 allows 2 videos globally but only 1 TikTok video: A2 and A3
    // (both TikTok) race for that single platform slot.
    await decide(videoOf(A, 2), "approved")
    const results = await Promise.all([
      create(await body(videoOf(A, 1), day(11), "09:00")),
      create(await body(videoOf(A, 2), day(11), "10:00")),
    ])
    const statuses = results.map((r) => r.status).sort()
    expect(statuses).toEqual([201, 409])
    expect(results.find((r) => r.status === 409)!.body.error).toBe("day-full")
  })

  it("requires explicit acknowledgement for preference conflicts and marks them persistently", async () => {
    const before = await counts()
    const windows = [
      { days: [0, 1, 2, 3, 4, 5, 6], start: "18:00", end: "21:00" },
    ]
    const refused = await call(
      putPreferences as Handler,
      req("PUT", "/api/schedule/preferences", {
        expectedVersion: 2,
        ownerTimeZone: "Asia/Manila",
        dailyLimit: 2,
        platformLimits: { tiktok: 1 },
        windows,
      }),
    )
    expect(refused.status).toBe(409)
    expect(refused.body.error).toBe("preference-conflicts")
    expect(refused.body.issues.length).toBe(before.s)
    expect(await counts()).toEqual(before)
    const accepted = await call(
      putPreferences as Handler,
      req("PUT", "/api/schedule/preferences", {
        expectedVersion: 2,
        ownerTimeZone: "Asia/Manila",
        dailyLimit: 2,
        platformLimits: { tiktok: 1 },
        windows,
        acknowledgeConflicts: true,
      }),
    )
    expect(accepted.status).toBe(200)
    expect(
      accepted.body.conflicts.every(
        (c: { problem: string }) => c.problem === "outside_windows",
      ),
    ).toBe(true)
    expect(accepted.body.invalidated).toHaveLength(before.s)
    const attention = await call(
      listRoute as Handler,
      req("GET", "/api/schedule?state=needs_attention"),
    )
    expect(attention.body.items).toHaveLength(before.s)
    for (const s of attention.body.items) {
      expect(s.invalidationReason).toBe("preferences_changed")
      const history = (await detail(s.id)).body.history
      expect(history.at(-1)).toMatchObject({
        kind: "invalidated",
        reason: "preferences_changed",
      })
    }
    // Saving the same preferences again changes nothing more.
    const again = await call(
      putPreferences as Handler,
      req("PUT", "/api/schedule/preferences", {
        expectedVersion: 3,
        ownerTimeZone: "Asia/Manila",
        dailyLimit: 2,
        platformLimits: { tiktok: 1 },
        windows,
      }),
    )
    expect(again.status).toBe(409)
    expect(again.body.issues.length).toBe(before.s)
    // Owner zone can't change under active schedules.
    expect(
      (
        await call(
          putPreferences as Handler,
          req("PUT", "/api/schedule/preferences", {
            expectedVersion: 3,
            ownerTimeZone: "UTC",
            windows,
            acknowledgeConflicts: true,
          }),
        )
      ).body.error,
    ).toBe("zone-in-use")
  })

  it("enforces publishing-window boundaries and reconfirms explicitly", async () => {
    const a1 = (
      await call(
        listRoute as Handler,
        req("GET", "/api/schedule?state=needs_attention&platform=tiktok"),
      )
    ).body.items.find(
      (s: { deliverableId: string }) => s.deliverableId === videoOf(A, 0),
    )
    const reconfirm = (b: Record<string, unknown>) =>
      call(
        reconfirmRoute as Handler,
        req("POST", `/api/schedule/${a1.id}/reconfirm`, b),
        ctx(a1.id),
      )
    const base = {
      requestId: randomUUID(),
      expectedRevision: a1.revision,
      expectedDecisionId: a1.decisionId,
    }
    // Keeping the old time is outside the new windows.
    expect((await reconfirm(base)).status).toBe(400)
    // End is exclusive, start inclusive.
    expect(
      (
        await reconfirm({
          ...base,
          requestId: randomUUID(),
          localDate: day(30),
          localTime: "21:00",
          timeZone: "Asia/Manila",
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await reconfirm({
          ...base,
          requestId: randomUUID(),
          localDate: day(30),
          localTime: "17:59",
          timeZone: "Asia/Manila",
        })
      ).status,
    ).toBe(400)
    const ok = await reconfirm({
      ...base,
      requestId: randomUUID(),
      localDate: day(30),
      localTime: "18:00",
      timeZone: "Asia/Manila",
    })
    expect(ok.status).toBe(200)
    expect(ok.body.schedule).toMatchObject({
      state: "scheduled",
      invalidatedAt: null,
      quotaDate: day(30),
      localTime: "18:00",
    })
    expect(
      (await detail(a1.id)).body.history.map((e: { kind: string }) => e.kind),
    ).toEqual(["created", "invalidated", "reconfirmed"])
  })

  it("refuses stale revisions; a concurrent cancel and reschedule has exactly one winner", async () => {
    const s = (
      await detail(
        (
          await call(
            listRoute as Handler,
            req("GET", "/api/schedule?state=scheduled"),
          )
        ).body.items[0].id,
      )
    ).body.schedule
    const stale = await call(
      rescheduleRoute as Handler,
      req("POST", `/api/schedule/${s.id}/reschedule`, {
        requestId: randomUUID(),
        expectedRevision: s.revision - 1,
        localDate: day(31),
        localTime: "19:00",
        timeZone: "Asia/Manila",
      }),
      ctx(s.id),
    )
    expect(stale).toMatchObject({
      status: 409,
      body: { error: "stale-schedule" },
    })
    const [r1, r2] = await Promise.all([
      call(
        rescheduleRoute as Handler,
        req("POST", `/api/schedule/${s.id}/reschedule`, {
          requestId: randomUUID(),
          expectedRevision: s.revision,
          localDate: day(31),
          localTime: "19:00",
          timeZone: "Asia/Manila",
        }),
        ctx(s.id),
      ),
      call(
        cancelRoute as Handler,
        req("POST", `/api/schedule/${s.id}/cancel`, {
          requestId: randomUUID(),
          expectedRevision: s.revision,
          reason: "Concurrent cancel",
        }),
        ctx(s.id),
      ),
    ])
    expect([r1.status, r2.status].sort()).toEqual([200, 409])
    expect([r1, r2].find((r) => r.status === 409)!.body.error).toBe(
      "stale-schedule",
    )
    const after = (await detail(s.id)).body
    expect(after.schedule.revision).toBe(s.revision + 1)
    expect(after.history.map((e: { revision: number }) => e.revision)).toEqual(
      after.history.map((_: unknown, i: number) => i + 1),
    )
    // Cancelling needs a reason and releases future capacity.
    if (after.schedule.status === "scheduled") {
      expect(
        (
          await call(
            cancelRoute as Handler,
            req("POST", `/api/schedule/${s.id}/cancel`, {
              requestId: randomUUID(),
              expectedRevision: after.schedule.revision,
              reason: " ",
            }),
            ctx(s.id),
          )
        ).status,
      ).toBe(400)
      const c = await call(
        cancelRoute as Handler,
        req("POST", `/api/schedule/${s.id}/cancel`, {
          requestId: randomUUID(),
          expectedRevision: after.schedule.revision,
          reason: "Release the slot",
        }),
        ctx(s.id),
      )
      expect(c.body.schedule.state).toBe("cancelled")
    }
    const released = (await detail(s.id)).body.schedule
    const reuse = await create(
      await body(s.deliverableId, released.quotaDate, "19:30"),
    )
    expect(reuse.status).toBe(201)
  })

  it("reports DST gaps and overlaps in previews and refuses them on create", async () => {
    const spring = nextTransition("forward")
    const fall = nextTransition("back")
    const gap = await call(
      previewRoute as Handler,
      req("POST", "/api/schedule/preview", {
        platform: "youtube_shorts",
        localDate: spring,
        localTime: "02:30",
        timeZone: "America/New_York",
        count: 0,
      }),
    )
    expect(gap.body.requested).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/doesn't exist/),
      candidates: [],
    })
    const overlap = await call(
      previewRoute as Handler,
      req("POST", "/api/schedule/preview", {
        platform: "youtube_shorts",
        localDate: fall,
        localTime: "01:30",
        timeZone: "America/New_York",
        count: 0,
      }),
    )
    expect(overlap.body.requested.ok).toBe(false)
    expect(
      overlap.body.requested.candidates.map(
        (c: { offsetMinutes: number }) => c.offsetMinutes,
      ),
    ).toEqual([-240, -300])
    const free = (
      await pool.query(
        "SELECT d.id FROM pixel_deliverables d WHERE NOT EXISTS (SELECT 1 FROM tempo_schedules s WHERE s.deliverable_id=d.id AND s.status='scheduled') LIMIT 1",
      )
    ).rows[0]
    if (free) {
      expect(
        (
          await create(
            await body(free.id, fall, "01:30", {
              timeZone: "America/New_York",
            }),
          )
        ).status,
      ).toBe(400)
      expect(
        (
          await create(
            await body(free.id, spring, "02:30", {
              timeZone: "America/New_York",
            }),
          )
        ).status,
      ).toBe(400)
    }
  })

  it("keeps a withdrawn approval's schedule blocked until an explicit reconfirmation", async () => {
    const active = (
      await call(
        listRoute as Handler,
        req("GET", "/api/schedule?state=scheduled"),
      )
    ).body.items[0]
    const original = active.decisionId
    await decide(active.deliverableId, "withdrawn")
    const blocked = (await detail(active.id)).body.schedule
    expect(blocked).toMatchObject({
      state: "needs_attention",
      invalidationReason: "approval_changed",
    })
    const verified = await call(
      verifyRoute as Handler,
      req("POST", `/api/schedule/${active.id}/verify`),
      ctx(active.id),
    )
    expect(verified.body).toMatchObject({
      state: "needs_attention",
      invalidatedNow: false,
    })
    expect(
      (
        await call(
          reconfirmRoute as Handler,
          req("POST", `/api/schedule/${active.id}/reconfirm`, {
            requestId: randomUUID(),
            expectedRevision: blocked.revision,
            expectedDecisionId: original,
          }),
          ctx(active.id),
        )
      ).body.error,
    ).toBe("not-eligible")
    // Reapproval alone doesn't reactivate it.
    const reapproved = await decide(active.deliverableId, "approved")
    expect((await detail(active.id)).body.schedule.state).toBe(
      "needs_attention",
    )
    const re = await call(
      reconfirmRoute as Handler,
      req("POST", `/api/schedule/${active.id}/reconfirm`, {
        requestId: randomUUID(),
        expectedRevision: blocked.revision,
        expectedDecisionId: reapproved.id,
      }),
      ctx(active.id),
    )
    expect(re.status).toBe(200)
    expect(re.body.schedule).toMatchObject({
      state: "scheduled",
      decisionId: reapproved.id,
    })
  })

  it("schedules in bulk with independently reported outcomes", async () => {
    const free = (
      await pool.query(
        "SELECT d.id FROM pixel_deliverables d WHERE NOT EXISTS (SELECT 1 FROM tempo_schedules s WHERE s.deliverable_id=d.id AND s.status='scheduled') ORDER BY d.id",
      )
    ).rows.map((r) => r.id as string)
    const taken = (
      await call(
        listRoute as Handler,
        req("GET", "/api/schedule?state=scheduled"),
      )
    ).body.items[0]
    const items = [
      ...(await Promise.all(
        free.map((id, i) => body(id, day(40 + i), "18:30")),
      )),
      await body(taken.deliverableId, day(50), "18:30"),
    ]
    expect(
      (
        await call(
          bulkRoute as Handler,
          req("POST", "/api/schedule/bulk", { items: [items[0], items[0]] }),
        )
      ).status,
    ).toBe(400)
    const res = await call(
      bulkRoute as Handler,
      req("POST", "/api/schedule/bulk", { items }),
    )
    expect(res.status).toBe(200)
    const byId = new Map(
      res.body.results.map((r: { deliverableId: string }) => [
        r.deliverableId,
        r,
      ]),
    )
    for (const id of free) expect(byId.get(id)).toMatchObject({ ok: true })
    expect(byId.get(taken.deliverableId)).toMatchObject({
      ok: false,
      status: 409,
      code: "already-scheduled",
    })
    const replay = await call(
      bulkRoute as Handler,
      req("POST", "/api/schedule/bulk", { items }),
    )
    for (const id of free)
      expect(
        replay.body.results.find(
          (r: { deliverableId: string }) => r.deliverableId === id,
        ),
      ).toMatchObject({ ok: true, replayed: true })
  })

  it("has no publishing side effects", async () => {
    const all = await call(listRoute as Handler, req("GET", "/api/schedule"))
    expect(all.text).not.toMatch(/publish(ed|ing)?/i)
    const kinds = (
      await pool.query(
        "SELECT DISTINCT kind FROM tempo_schedule_events ORDER BY 1",
      )
    ).rows.map((r) => r.kind)
    expect(
      kinds.every((k) =>
        [
          "created",
          "rescheduled",
          "cancelled",
          "superseded",
          "invalidated",
          "reconfirmed",
        ].includes(k),
      ),
    ).toBe(true)
    const statuses = (
      await pool.query("SELECT DISTINCT status FROM tempo_schedules")
    ).rows.map((r) => r.status)
    expect(
      statuses.every((s) =>
        ["scheduled", "cancelled", "superseded"].includes(s),
      ),
    ).toBe(true)
  })
})
