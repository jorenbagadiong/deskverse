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
  renderVeraFixtureVideos,
  seedVideos,
  settle,
  ticketVersion,
  worker,
} from "../../scripts/vera/fixtures"
import { createScratchDatabase, type ScratchDatabase } from "./helpers"
import { CHECKLIST, type Checklist } from "@/lib/approvals/policy"
import { approvalEligibility, recordDecision } from "@/server/approvals/store"
import { createBackup, restoreBackup } from "@/server/backup/backup"
import { journal } from "@/server/db/journal"
import {
  migrationsFolder,
  migrationStatus,
  runMigrations,
} from "@/server/db/migrations"
import { createDatabase, createPool } from "@/server/db/pool"
import { ticketRenderStorage } from "@/server/pixel/store"
import {
  cancelSchedule,
  createSchedule,
  evaluateSchedule,
  getSchedule,
  listSchedules,
  reconfirmSchedule,
  rescheduleSchedule,
  saveTempoSettings,
  scheduleHistory,
  type CreateScheduleInput,
} from "@/server/tempo/store"
import { changeStatus, updateProduct } from "@/server/tickets/repository"
import { createVeraHandler } from "@/server/vera/handler"

/**
 * Tempo scheduling foundation (DV-007A Phase A) on real PostgreSQL, real
 * Pixel MP4s, real Vera reviews and explicit human approvals. Scratch
 * databases and a temporary media folder only (tests/db/helpers.ts guards).
 */

const NOW = Date.parse("2026-12-01T00:00:00Z")
const at = { now: () => new Date(NOW) }
const checklist = Object.fromEntries(
  Object.keys(CHECKLIST).map((k) => [k, true]),
) as Checklist
const commands = { ffmpeg: "ffmpeg", ffprobe: "ffprobe" }

let scratch: ScratchDatabase
let restoredFrom08: ScratchDatabase
let pool: pg.Pool
let sites: FixtureSites
let temp = ""
let root = ""
type Seed = Awaited<ReturnType<typeof seedVideos>>
let A: Seed
let B: Seed
const migrationEvidence: Record<string, unknown> = {}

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

async function decide(id: string, kind: "approved" | "withdrawn" | "rejected") {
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
        reason: kind === "approved" ? "" : "Tempo test",
        checklist: kind === "approved" ? checklist : null,
        revision: null,
      },
      root,
    )
  ).decision
}

const decisionOf = async (id: string) =>
  (await approvalEligibility(pool, id, root)).decision!.id

async function request(
  id: string,
  localDate: string,
  localTime: string,
  extra: Partial<CreateScheduleInput> = {},
): Promise<CreateScheduleInput> {
  const live = await approvalEligibility(pool, id, root)
  return {
    requestId: randomUUID(),
    ticketId: live.candidate.ticketId,
    productId: live.candidate.productId,
    deliverableId: id,
    expectedDecisionId: live.decision?.id ?? randomUUID(),
    platform: live.candidate.snapshot.ticket.platform as "tiktok",
    priority: "normal",
    localDate,
    localTime,
    timeZone: "Asia/Manila",
    ...extra,
  }
}

const schedule = (input: CreateScheduleInput) =>
  createSchedule(pool, input, root, at)

async function tables(db: pg.Pool) {
  const names = (
    await db.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
    )
  ).rows.map((r) => r.tablename as string)
  const out: Record<string, string> = {}
  for (const name of names)
    out[name] = (
      await db.query(
        `SELECT count(*) || ':' || md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS v FROM "${name}" x`,
      )
    ).rows[0].v
  return out
}

beforeAll(async () => {
  scratch = await createScratchDatabase("tempo")
  restoredFrom08 = await createScratchDatabase("tempo08")
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "deskverse-tempo-db-"))
  root = path.join(temp, "data")
  await fs.mkdir(root)
  // The 0008 checkout's migration folder: everything before Tempo.
  const folder08 = path.join(temp, "migrations-0008")
  await fs.cp(migrationsFolder(), folder08, { recursive: true })
  const journal08 = { ...journal, entries: journal.entries.slice(0, 9) }
  expect(journal08.entries.at(-1)!.tag).toBe("0008_automatic_campaign_handoffs")
  await fs.writeFile(
    path.join(folder08, "meta", "_journal.json"),
    JSON.stringify(journal08),
  )
  pool = createPool(scratch.config, { max: 12 })
  await runMigrations(pool, journal08, folder08)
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
    count: 2,
    platform: "youtube_shorts",
  })
  await review(
    A,
    [0, 1, 2].map((i) => videoOf(A, i)),
  )
  await review(
    B,
    [0, 1].map((i) => videoOf(B, i)),
  )
  for (const id of [videoOf(A, 0), videoOf(A, 1), videoOf(B, 0), videoOf(B, 1)])
    await decide(id, "approved")

  // Upgrade evidence: back up the populated 0008 database, restore it into a
  // new database, then apply 0009 there and compare every pre-existing table.
  await pool.end()
  const backup = await createBackup({
    db: scratch.config,
    journal: journal08,
    dataRoot: root,
    backupsRoot: path.join(temp, "backups"),
    projectRoot: process.cwd(),
    deskverseVersion: "DV-007A Phase A test",
    checkProcesses: false,
  })
  const restore = await restoreBackup({
    dir: backup.dir,
    target: restoredFrom08.config,
    dataRoot: path.join(temp, "restored-08"),
    journal: journal08,
  })
  migrationEvidence.restoredAt = restore.migration
  const restoredPool = createPool(restoredFrom08.config, { max: 2 })
  try {
    const before = await tables(restoredPool)
    migrationEvidence.applied = await runMigrations(
      restoredPool,
      journal,
      migrationsFolder(),
    )
    const after = await tables(restoredPool)
    migrationEvidence.before = before
    migrationEvidence.after = after
    migrationEvidence.status08 = await migrationStatus(restoredPool, journal08)
  } finally {
    await restoredPool.end()
  }
  pool = createPool(scratch.config, { max: 12 })
  await runMigrations(pool, journal, migrationsFolder())
}, 900_000)

afterAll(async () => {
  await pool?.end().catch(() => {})
  await sites?.close()
  await scratch?.drop()
  await restoredFrom08?.drop()
  if (temp) await fs.rm(temp, { recursive: true, force: true })
})

describe("Tempo scheduling foundation (real PostgreSQL)", () => {
  it("upgrades a restored, populated 0008 database without data loss", () => {
    expect(migrationEvidence.restoredAt).toBe(
      "0008_automatic_campaign_handoffs",
    )
    expect(migrationEvidence.applied).toEqual([
      "0009_tempo_scheduling",
      "0010_relay_publications",
      "0011_relay_history_recovery",
    ])
    const before = migrationEvidence.before as Record<string, string>
    const after = migrationEvidence.after as Record<string, string>
    expect(Number(before.approval_decisions.split(":")[0])).toBe(4)
    expect(Number(before.pixel_deliverables.split(":")[0])).toBe(5)
    for (const [table, value] of Object.entries(before))
      expect(after[table], table).toBe(value)
    for (const table of [
      "tempo_settings",
      "tempo_schedules",
      "tempo_schedule_events",
    ])
      expect(after[table]).toMatch(/^0:/)
    // Rollback evidence: 0008 code reports a 0009 database as newer than itself.
    expect(migrationEvidence.status08).toMatchObject({ ahead: true })
  })

  it("requires explicit owner settings with optimistic versions", async () => {
    await expect(
      schedule(await request(videoOf(A, 0), "2027-01-05", "10:00")),
    ).rejects.toMatchObject({
      status: 409,
      code: "tempo-unconfigured",
    })
    const first = await saveTempoSettings(
      pool,
      { ownerTimeZone: "Asia/Manila" },
      null,
      at,
    )
    expect(first.settings).toMatchObject({
      ownerTimeZone: "Asia/Manila",
      dailyLimit: 1,
      version: 1,
    })
    await expect(
      saveTempoSettings(pool, { ownerTimeZone: "Asia/Manila" }, null, at),
    ).rejects.toMatchObject({ status: 409, code: "stale-settings" })
    await expect(
      pool.query(
        "INSERT INTO tempo_settings (id, owner_time_zone) VALUES (2, 'UTC')",
      ),
    ).rejects.toThrow()
  })

  it("pins the exact live approval and is idempotent per request", async () => {
    // A3 has a Vera review but no human approval.
    await expect(
      schedule(await request(videoOf(A, 2), "2027-01-05", "11:00")),
    ).rejects.toMatchObject({
      status: 409,
      code: "not-eligible",
    })
    const id = videoOf(A, 0)
    const live = await approvalEligibility(pool, id, root)
    await expect(
      schedule({
        ...(await request(id, "2027-01-05", "10:00")),
        expectedDecisionId: randomUUID(),
      }),
    ).rejects.toMatchObject({ status: 409, code: "approval-changed" })
    await expect(
      schedule({
        ...(await request(id, "2027-01-05", "10:00")),
        platform: "youtube_shorts",
      }),
    ).rejects.toMatchObject({ status: 400 })
    const input = await request(id, "2027-01-05", "10:00")
    const created = await schedule(input)
    expect(created.replayed).toBe(false)
    expect(created.schedule).toMatchObject({
      deliverableId: id,
      deliverableSha256: live.decision!.deliverable_sha256,
      decisionId: live.decision!.id,
      reviewId: live.review!.id,
      reviewVersion: live.review!.version,
      reviewChecksum: live.review!.checksum,
      platform: "tiktok",
      scheduledAt: "2027-01-05T02:00:00.000Z",
      quotaDate: "2027-01-05",
      ownerTimeZone: "Asia/Manila",
      revision: 1,
      state: "scheduled",
    })
    const replay = await schedule(input)
    expect(replay.replayed).toBe(true)
    expect(replay.schedule.id).toBe(created.schedule.id)
    expect(replay.event.id).toBe(created.event.id)
    await expect(
      schedule({ ...input, localTime: "10:30" }),
    ).rejects.toMatchObject({
      status: 409,
      code: "request-reused",
    })
    await expect(
      schedule(await request(id, "2027-01-06", "10:00")),
    ).rejects.toMatchObject({
      status: 409,
      code: "already-scheduled",
    })
  })

  it("counts the global daily limit in the owner zone, whatever zone a time is entered in", async () => {
    // 2027-01-04 23:30 in New York is 2027-01-05 12:30 in Manila: the same full owner day.
    await expect(
      schedule(
        await request(videoOf(A, 1), "2027-01-04", "23:30", {
          timeZone: "America/New_York",
        }),
      ),
    ).rejects.toMatchObject({ status: 409, code: "day-full" })
    // Rejected before anything was written.
    expect(
      (await pool.query("SELECT count(*)::int AS n FROM tempo_schedules"))
        .rows[0].n,
    ).toBe(1)
  })

  it("lets exactly the allowed videos win concurrent requests for the final slots, across tickets and platforms", async () => {
    await saveTempoSettings(
      pool,
      {
        ownerTimeZone: "Asia/Manila",
        dailyLimit: 2,
        platformLimits: { youtube_shorts: 1 },
      },
      1,
      at,
    )
    const inputs = [
      await request(videoOf(A, 1), "2027-01-06", "09:00"),
      await request(videoOf(B, 0), "2027-01-06", "10:00"),
      // Entered in UTC: 01:00 UTC is 09:00 on the same Manila owner day.
      await request(videoOf(B, 1), "2027-01-06", "01:00", { timeZone: "UTC" }),
    ]
    const results = await Promise.allSettled(inputs.map((i) => schedule(i)))
    const won = results.filter((r) => r.status === "fulfilled")
    const lost = results.filter((r) => r.status === "rejected")
    expect(won).toHaveLength(2)
    expect(lost).toHaveLength(1)
    expect((lost[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: "day-full",
    })
    const day = (
      await pool.query(
        "SELECT platform, count(*)::int AS n FROM tempo_schedules WHERE status='scheduled' AND quota_date='2027-01-06' GROUP BY platform ORDER BY platform",
      )
    ).rows
    expect(day).toEqual([
      { platform: "tiktok", n: 1 },
      { platform: "youtube_shorts", n: 1 },
    ])
  })

  it("refuses settings that would invalidate existing quota days", async () => {
    await expect(
      saveTempoSettings(
        pool,
        { ownerTimeZone: "Asia/Manila", dailyLimit: 1 },
        2,
        at,
      ),
    ).rejects.toMatchObject({ status: 409, code: "preference-conflicts" })
    await expect(
      saveTempoSettings(pool, { ownerTimeZone: "UTC", dailyLimit: 2 }, 2, at),
    ).rejects.toMatchObject({ status: 409, code: "zone-in-use" })
  })

  it("handles daylight-saving times: refuses gaps, requires a choice in overlaps", async () => {
    const loser = (
      await pool.query(
        "SELECT id FROM pixel_deliverables d WHERE d.ticket_id=$1 AND NOT EXISTS (SELECT 1 FROM tempo_schedules s WHERE s.deliverable_id=d.id)",
        [B.ticketId],
      )
    ).rows[0].id as string
    await expect(
      schedule(
        await request(loser, "2027-03-14", "02:30", {
          timeZone: "America/New_York",
        }),
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/doesn't exist/),
    })
    await expect(
      schedule(
        await request(loser, "2027-11-07", "01:30", {
          timeZone: "America/New_York",
        }),
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/happens twice/),
    })
    const { schedule: s } = await schedule(
      await request(loser, "2027-11-07", "01:30", {
        timeZone: "America/New_York",
        offsetMinutes: -300,
      }),
    )
    expect(s).toMatchObject({
      scheduledAt: "2027-11-07T06:30:00.000Z",
      timeZone: "America/New_York",
      localDate: "2027-11-07",
      localTime: "01:30",
      utcOffsetMinutes: -300,
      quotaDate: "2027-11-07",
    })
    // PostgreSQL's own tz data agrees with the stored local and owner-zone values (check constraints).
    const row = (
      await pool.query(
        "SELECT (scheduled_at AT TIME ZONE 'America/New_York')::text AS ny, (scheduled_at AT TIME ZONE 'Asia/Manila')::text AS mnl FROM tempo_schedules WHERE id=$1",
        [s.id],
      )
    ).rows[0]
    expect(row).toEqual({
      ny: "2027-11-07 01:30:00",
      mnl: "2027-11-07 14:30:00",
    })
  })

  it("refuses stale revisions and lets only one of a concurrent cancel and reschedule win", async () => {
    const id = videoOf(A, 1)
    const target = (
      await pool.query(
        "SELECT id FROM tempo_schedules WHERE deliverable_id=$1",
        [id],
      )
    ).rows[0].id as string
    const [r1, r2] = await Promise.allSettled([
      rescheduleSchedule(
        pool,
        target,
        {
          requestId: randomUUID(),
          expectedRevision: 1,
          localDate: "2027-01-08",
          localTime: "09:00",
          timeZone: "Asia/Manila",
        },
        root,
        at,
      ),
      cancelSchedule(
        pool,
        target,
        {
          requestId: randomUUID(),
          expectedRevision: 1,
          reason: "Owner changed plans",
        },
        at,
      ),
    ])
    const outcomes = [r1.status, r2.status].sort()
    expect(outcomes).toEqual(["fulfilled", "rejected"])
    const failure = (
      [r1, r2].find((r) => r.status === "rejected") as PromiseRejectedResult
    ).reason
    expect(failure).toMatchObject({ status: 409, code: "stale-schedule" })
    let current = await getSchedule(pool, target, at)
    expect(current.revision).toBe(2)
    if (current.status === "scheduled")
      current = (
        await cancelSchedule(
          pool,
          target,
          {
            requestId: randomUUID(),
            expectedRevision: 2,
            reason: "Owner changed plans",
          },
          at,
        )
      ).schedule
    expect(current.status).toBe("cancelled")
    await expect(
      cancelSchedule(
        pool,
        target,
        {
          requestId: randomUUID(),
          expectedRevision: current.revision,
          reason: "Again",
        },
        at,
      ),
    ).rejects.toMatchObject({ status: 409, code: "schedule-closed" })
    // A cancelled schedule no longer blocks a new one for the same video.
    const again = await schedule(await request(id, "2027-01-09", "09:00"))
    expect(again.schedule.state).toBe("scheduled")
    const history = await scheduleHistory(pool, target)
    expect(history.map((e) => e.revision)).toEqual(history.map((_, i) => i + 1))
    expect(history.at(-1)!.kind).toBe("cancelled")
  })

  it("rolls back a failed scheduling transaction completely", async () => {
    const id = videoOf(A, 2)
    await decide(id, "approved")
    const input = await request(id, "2027-01-10", "09:00")
    await expect(
      createSchedule(pool, input, root, {
        ...at,
        beforeCommit: () => {
          throw new Error("injected failure before commit")
        },
      }),
    ).rejects.toThrow(/injected/)
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM tempo_schedules WHERE deliverable_id=$1",
          [id],
        )
      ).rows[0].n,
    ).toBe(0)
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM tempo_schedule_events WHERE request_id=$1",
          [input.requestId],
        )
      ).rows[0].n,
    ).toBe(0)
  })

  it("serializes concurrent duplicates: one schedule per video, identical replays share it", async () => {
    const id = videoOf(A, 2)
    const input = await request(id, "2027-01-10", "09:00")
    const other = await request(id, "2027-01-10", "11:00")
    const results = await Promise.allSettled([
      schedule(input),
      schedule(input),
      schedule(other),
    ])
    const active = (
      await pool.query(
        "SELECT id FROM tempo_schedules WHERE deliverable_id=$1 AND status='scheduled'",
        [id],
      )
    ).rows
    expect(active).toHaveLength(1)
    for (const r of results)
      if (r.status === "fulfilled")
        expect(r.value.schedule.id).toBe(active[0].id)
      else
        expect(r.reason).toMatchObject({
          status: 409,
          code: "already-scheduled",
        })
    expect(
      results.filter((r) => r.status === "fulfilled").length,
    ).toBeGreaterThanOrEqual(1)
    const s = await getSchedule(pool, active[0].id)
    await cancelSchedule(
      pool,
      s.id,
      {
        requestId: randomUUID(),
        expectedRevision: s.revision,
        reason: "Concurrency fixture",
      },
      at,
    )
  })

  it("never leaves an active, valid schedule behind when an approval is withdrawn concurrently", async () => {
    const id = videoOf(A, 2)
    const input = await request(id, "2027-01-10", "09:00")
    const [created] = await Promise.allSettled([
      schedule(input),
      decide(id, "withdrawn"),
    ])
    const rows = (
      await pool.query(
        "SELECT status, invalidated_at, invalidation_reason FROM tempo_schedules WHERE deliverable_id=$1 AND status <> 'cancelled'",
        [id],
      )
    ).rows
    if (created.status === "fulfilled") {
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        status: "scheduled",
        invalidation_reason: "approval_changed",
      })
    } else {
      expect(created.reason).toMatchObject({ status: 409 })
      expect(rows).toHaveLength(0)
    }
    await decide(id, "approved")
    if (created.status === "fulfilled") {
      const s = created.value.schedule
      const re = await reconfirmSchedule(
        pool,
        s.id,
        {
          requestId: randomUUID(),
          expectedRevision: (await getSchedule(pool, s.id)).revision,
          expectedDecisionId: await decisionOf(id),
        },
        root,
        at,
      )
      expect(re.schedule.state).toBe("scheduled")
    } else await schedule(await request(id, "2027-01-10", "09:00"))
  })

  it("orders a schedule and a withdrawal deterministically in both directions; a withdrawn approval never leaves an actionable schedule", async () => {
    const id = videoOf(A, 2)
    const free = async () => {
      const active = (
        await pool.query(
          "SELECT id FROM tempo_schedules WHERE deliverable_id=$1 AND status='scheduled'",
          [id],
        )
      ).rows[0]
      if (active) {
        const s = await getSchedule(pool, active.id)
        await cancelSchedule(
          pool,
          s.id,
          {
            requestId: randomUUID(),
            expectedRevision: s.revision,
            reason: "Ordering fixture",
          },
          at,
        )
      }
    }
    // Both operations take ticket row → pixel-deliverable → vera-review locks
    // in that order. A blocker holding the vera-review advisory lock lets the
    // first operation take the ticket lock and wait, so the second queues on
    // the ticket row behind it: a forced, observable order.
    const waiting = async (n: number) => {
      for (let i = 0; i < 200; i++) {
        const { rows } = await pool.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        )
        if (rows[0].n >= n) return
        await new Promise((r) => setTimeout(r, 25))
      }
      throw new Error(`expected ${n} waiting backends`)
    }
    async function ordered<T, U>(
      first: () => Promise<T>,
      second: () => Promise<U>,
    ) {
      const blocker = await pool.connect()
      try {
        await blocker.query("BEGIN")
        await blocker.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`vera-review:${id}`],
        )
        const one = first()
        await waiting(1)
        const two = second()
        await waiting(2)
        await blocker.query("COMMIT")
        return await Promise.allSettled([one, two])
      } finally {
        blocker.release()
      }
    }
    await free()

    // Schedule first, withdrawal second: the schedule commits, then the
    // withdrawal's trigger invalidates it in the withdrawal's own transaction.
    const input1 = await request(id, "2027-01-10", "09:00")
    const [c1, w1] = await ordered(
      () => schedule(input1),
      () => decide(id, "withdrawn"),
    )
    expect(c1.status).toBe("fulfilled")
    expect(w1.status).toBe("fulfilled")
    const s1 = (
      c1 as PromiseFulfilledResult<Awaited<ReturnType<typeof schedule>>>
    ).value.schedule
    const after1 = await getSchedule(pool, s1.id, at)
    expect(after1).toMatchObject({
      status: "scheduled",
      state: "needs_attention",
      invalidationReason: "approval_changed",
    })
    expect((await scheduleHistory(pool, s1.id)).map((e) => e.kind)).toEqual([
      "created",
      "invalidated",
    ])
    expect((await evaluateSchedule(pool, s1.id, root, at)).state).toBe(
      "needs_attention",
    )
    await expect(
      reconfirmSchedule(
        pool,
        s1.id,
        {
          requestId: randomUUID(),
          expectedRevision: after1.revision,
          expectedDecisionId: s1.decisionId,
        },
        root,
        at,
      ),
    ).rejects.toMatchObject({ status: 409, code: "not-eligible" })
    await decide(id, "approved")
    await free()

    // Withdrawal first, schedule second: the schedule request waits for the
    // withdrawal to commit, then live eligibility refuses it; nothing is written.
    const input2 = await request(id, "2027-01-10", "09:00")
    const [w2, c2] = await ordered(
      () => decide(id, "withdrawn"),
      () => schedule(input2),
    )
    expect(w2.status).toBe("fulfilled")
    expect(c2.status).toBe("rejected")
    expect((c2 as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: "not-eligible",
    })
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM tempo_schedule_events WHERE request_id=$1",
          [input2.requestId],
        )
      ).rows[0].n,
    ).toBe(0)

    // No schedule anywhere pins a decision that is no longer its video's
    // current approval while still counting as actionable.
    const actionableOnStale = (
      await pool.query(
        `SELECT s.id FROM tempo_schedules s
          WHERE s.status = 'scheduled' AND s.invalidated_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM approval_decisions a WHERE a.id = s.decision_id AND a.kind = 'approved'
                              AND NOT EXISTS (SELECT 1 FROM approval_decisions n WHERE n.previous_id = a.id))`,
      )
    ).rows
    expect(actionableOnStale).toEqual([])
    await decide(id, "approved")
  })

  it("persistently invalidates on withdrawal and requires reconfirmation against the new approval", async () => {
    const id = videoOf(A, 1)
    const s = (
      await pool.query(
        "SELECT * FROM tempo_schedules WHERE deliverable_id=$1 AND status='scheduled'",
        [id],
      )
    ).rows[0]
    const original = await decisionOf(id)
    const withdrawn = await decide(id, "withdrawn")
    let current = await getSchedule(pool, s.id, at)
    expect(current).toMatchObject({
      state: "needs_attention",
      invalidationReason: "approval_changed",
      decisionId: original,
    })
    // The replayed approval receipt still says "eligible"; Tempo uses live eligibility instead.
    await expect(
      reconfirmSchedule(
        pool,
        s.id,
        {
          requestId: randomUUID(),
          expectedRevision: current.revision,
          expectedDecisionId: original,
        },
        root,
        at,
      ),
    ).rejects.toMatchObject({ status: 409, code: "not-eligible" })
    expect(withdrawn.kind).toBe("withdrawn")
    const reapproved = await decide(id, "approved")
    current = await getSchedule(pool, s.id, at)
    expect(current.state).toBe("needs_attention")
    const re = await reconfirmSchedule(
      pool,
      s.id,
      {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        expectedDecisionId: reapproved.id,
      },
      root,
      at,
    )
    expect(re.schedule).toMatchObject({
      state: "scheduled",
      decisionId: reapproved.id,
      invalidatedAt: null,
    })
    const kinds = (await scheduleHistory(pool, s.id)).map((e) => e.kind)
    expect(kinds).toEqual(["created", "invalidated", "reconfirmed"])
  })

  it("invalidates on a newer Vera review and repins on reconfirmation", async () => {
    const id = videoOf(A, 0)
    const s = (
      await pool.query(
        "SELECT * FROM tempo_schedules WHERE deliverable_id=$1 AND status='scheduled'",
        [id],
      )
    ).rows[0]
    await review(A, [id])
    let current = await getSchedule(pool, s.id, at)
    expect(current).toMatchObject({
      state: "needs_attention",
      invalidationReason: "new_vera_review",
    })
    await expect(
      reconfirmSchedule(
        pool,
        s.id,
        {
          requestId: randomUUID(),
          expectedRevision: current.revision,
          expectedDecisionId: s.decision_id,
        },
        root,
        at,
      ),
    ).rejects.toMatchObject({ status: 409, code: "not-eligible" })
    const approved = await decide(id, "approved")
    current = await getSchedule(pool, s.id, at)
    const re = await reconfirmSchedule(
      pool,
      s.id,
      {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        expectedDecisionId: approved.id,
      },
      root,
      at,
    )
    expect(re.schedule.reviewId).not.toBe(s.review_id)
    expect(re.schedule.reviewVersion).toBe(2)
    expect(re.schedule.state).toBe("scheduled")
  })

  it("keeps an edit-and-revert invalidation until the owner reconfirms", async () => {
    const id = videoOf(A, 0)
    const s = (
      await pool.query(
        "SELECT * FROM tempo_schedules WHERE deliverable_id=$1 AND status='scheduled'",
        [id],
      )
    ).rows[0]
    const db = createDatabase(pool)
    const productId = A.products[0].productId
    const original = (
      await pool.query("SELECT description FROM ticket_products WHERE id=$1", [
        productId,
      ])
    ).rows[0].description
    await updateProduct(db, A.ticketId, productId, {
      description: `${original} (edited)`,
    })
    expect(
      (await approvalEligibility(pool, id, root)).eligibility.eligible,
    ).toBe(false)
    await updateProduct(db, A.ticketId, productId, { description: original })
    // Live eligibility recovers once the edit is reverted…
    expect(
      (await approvalEligibility(pool, id, root)).eligibility.eligible,
    ).toBe(true)
    // …but the schedule stays invalidated, and evaluation doesn't clear it.
    const current = await getSchedule(pool, s.id, at)
    expect(current).toMatchObject({
      state: "needs_attention",
      invalidationReason: "product_inputs_changed",
    })
    expect((await evaluateSchedule(pool, s.id, root, at)).state).toBe(
      "needs_attention",
    )
    const re = await reconfirmSchedule(
      pool,
      s.id,
      {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        expectedDecisionId: await decisionOf(id),
      },
      root,
      at,
    )
    expect(re.schedule.state).toBe("scheduled")
    const history = await scheduleHistory(pool, s.id)
    const invalidations = history.filter((e) => e.kind === "invalidated")
    expect(invalidations.map((e) => e.reason)).toContain(
      "product_inputs_changed",
    )
    expect(invalidations).toHaveLength(2)
  })

  it("keeps an archive-and-restore invalidation", async () => {
    const db = createDatabase(pool)
    const before = (
      await pool.query(
        "SELECT id FROM tempo_schedules WHERE ticket_id=$1 AND status='scheduled'",
        [B.ticketId],
      )
    ).rows
    expect(before.length).toBeGreaterThan(0)
    await changeStatus(
      db,
      B.ticketId,
      await ticketVersion(pool, B.ticketId),
      "archived",
    )
    await changeStatus(
      db,
      B.ticketId,
      await ticketVersion(pool, B.ticketId),
      "draft",
    )
    const after = (
      await pool.query(
        "SELECT invalidation_reason FROM tempo_schedules WHERE ticket_id=$1 AND status='scheduled'",
        [B.ticketId],
      )
    ).rows
    expect(after.map((r) => r.invalidation_reason)).toEqual(
      before.map(() => "ticket_archived"),
    )
    for (const { id } of before)
      expect((await getSchedule(pool, id, at)).state).toBe("needs_attention")
  })

  it("detects a media mismatch at evaluation and keeps it after the file is restored", async () => {
    const id = videoOf(A, 1)
    const s = (
      await pool.query(
        "SELECT * FROM tempo_schedules WHERE deliverable_id=$1 AND status='scheduled'",
        [id],
      )
    ).rows[0]
    expect((await evaluateSchedule(pool, s.id, root, at)).state).toBe(
      "scheduled",
    )
    const pixelJobId = A.deliverables.find((d) => d.id === id)!.pixel_job_id
    const file =
      (await ticketRenderStorage(root).resolveCompletedOutput(pixelJobId))!
    const bytes = await fs.readFile(file.path)
    await fs.chmod(file.path, 0o600)
    await fs.writeFile(file.path, Buffer.alloc(bytes.length))
    try {
      const checked = await evaluateSchedule(pool, s.id, root, at)
      expect(checked).toMatchObject({
        state: "needs_attention",
        invalidatedNow: true,
        reasons: ["media_integrity"],
      })
    } finally {
      await fs.writeFile(file.path, bytes)
      await fs.chmod(file.path, 0o400)
    }
    expect((await evaluateSchedule(pool, s.id, root, at)).state).toBe(
      "needs_attention",
    )
    const current = await getSchedule(pool, s.id, at)
    const re = await reconfirmSchedule(
      pool,
      s.id,
      {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        expectedDecisionId: await decisionOf(id),
      },
      root,
      at,
    )
    expect(re.schedule.state).toBe("scheduled")
  })

  it("invalidates on a newer Pixel version and supersedes the old schedule when the new version is scheduled", async () => {
    const oldId = videoOf(A, 0)
    const old = (
      await pool.query(
        "SELECT * FROM tempo_schedules WHERE deliverable_id=$1 AND status='scheduled'",
        [oldId],
      )
    ).rows[0]
    const db = createDatabase(pool)
    await changeStatus(
      db,
      A.ticketId,
      await ticketVersion(pool, A.ticketId),
      "ready",
    )
    const product = A.products[0]
    await renderVeraFixtureVideos({ pool, dataRoot: root }, A.ticketId, [
      {
        productId: product.productId,
        scriptId: product.scriptId!,
        assetIds: product.assetIds,
        rightsAcknowledged: true,
      },
    ])
    expect((await getSchedule(pool, old.id, at)).invalidationReason).toBe(
      "new_pixel_version",
    )
    const newer = (
      await pool.query(
        "SELECT * FROM pixel_deliverables WHERE product_id=$1 ORDER BY deliverable_version DESC LIMIT 1",
        [product.productId],
      )
    ).rows[0]
    const run = await planVera(pool, root, A.ticketId, [
      { productId: product.productId, deliverableId: newer.id },
    ])
    const w = worker(pool, [
      createVeraHandler({ pool, dataRoot: root, commands }),
    ])
    try {
      expect(await settle(pool, run.runId)).toBe("completed")
    } finally {
      await w.stop()
    }
    await decide(newer.id, "approved")
    // The old version's slot (2027-01-05, limit 2) is released by superseding it.
    const created = await schedule(
      await request(newer.id, "2027-01-05", "10:00"),
    )
    const superseded = await getSchedule(pool, old.id, at)
    expect(superseded).toMatchObject({
      status: "superseded",
      state: "superseded",
      supersededBy: created.schedule.id,
    })
    expect((await scheduleHistory(pool, old.id)).at(-1)!.kind).toBe(
      "superseded",
    )
    await expect(
      reconfirmSchedule(
        pool,
        old.id,
        {
          requestId: randomUUID(),
          expectedRevision: superseded.revision,
          expectedDecisionId: randomUUID(),
        },
        root,
        at,
      ),
    ).rejects.toMatchObject({ status: 409 })
  })

  it("enforces append-only history and pinned rows in PostgreSQL itself", async () => {
    const s = (
      await pool.query(
        "SELECT * FROM tempo_schedules WHERE status='scheduled' AND invalidated_at IS NULL LIMIT 1",
      )
    ).rows[0]
    const ev = (
      await pool.query(
        "SELECT id FROM tempo_schedule_events WHERE schedule_id=$1 LIMIT 1",
        [s.id],
      )
    ).rows[0]
    await expect(
      pool.query("UPDATE tempo_schedule_events SET details='{}' WHERE id=$1", [
        ev.id,
      ]),
    ).rejects.toThrow(/immutable/)
    await expect(
      pool.query("DELETE FROM tempo_schedule_events WHERE id=$1", [ev.id]),
    ).rejects.toThrow(/immutable/)
    await expect(
      pool.query("TRUNCATE tempo_schedule_events CASCADE"),
    ).rejects.toThrow()
    await expect(
      pool.query("DELETE FROM tempo_schedules WHERE id=$1", [s.id]),
    ).rejects.toThrow(/immutable/)
    // A change without its history event fails at commit.
    await expect(
      pool.query(
        "UPDATE tempo_schedules SET priority='high', revision=revision+1 WHERE id=$1",
        [s.id],
      ),
    ).rejects.toThrow(/no history event/)
    // Revisions advance by exactly one.
    await expect(
      pool.query("UPDATE tempo_schedules SET priority='high' WHERE id=$1", [
        s.id,
      ]),
    ).rejects.toThrow(/revision/)
    // Pins and identity are immutable.
    await expect(
      pool.query(
        "UPDATE tempo_schedules SET deliverable_version=99, revision=revision+1 WHERE id=$1",
        [s.id],
      ),
    ).rejects.toThrow()
    await expect(
      pool.query(
        "UPDATE tempo_schedules SET decision_id=gen_random_uuid(), revision=revision+1 WHERE id=$1",
        [s.id],
      ),
    ).rejects.toThrow()
    // Local time and quota day must agree with the instant (checked with PostgreSQL's tz data).
    await expect(
      pool.query(
        "UPDATE tempo_schedules SET quota_date = quota_date + 1, revision=revision+1 WHERE id=$1",
        [s.id],
      ),
    ).rejects.toThrow(/quota_date_check/)
    const closed = (
      await pool.query(
        "SELECT id FROM tempo_schedules WHERE status='cancelled' LIMIT 1",
      )
    ).rows[0]
    await expect(
      pool.query(
        "UPDATE tempo_schedules SET priority='high', revision=revision+1 WHERE id=$1",
        [closed.id],
      ),
    ).rejects.toThrow(/immutable/)
    expect((await getSchedule(pool, s.id)).revision).toBe(s.revision)
  })

  it("survives a restart and reports Due (not Published) only after live revalidation", async () => {
    await pool.end()
    pool = createPool(scratch.config, { max: 12 })
    const { items } = await listSchedules(pool, { status: "scheduled" }, at)
    const valid = items.find((s) => s.state === "scheduled")!
    expect(valid).toBeDefined()
    const later = {
      now: () => new Date(Date.parse(valid.scheduledAt) + 60_000),
    }
    expect((await getSchedule(pool, valid.id, later)).state).toBe("due")
    const verified = await evaluateSchedule(pool, valid.id, root, later)
    expect(verified).toMatchObject({
      state: "due",
      invalidatedNow: false,
      reasons: [],
    })
    expect(Object.keys(verified.schedule)).not.toContain("publishedAt")
  })

  it("is included in format-3 backups and keeps its triggers after restore", async () => {
    const target = await createScratchDatabase("tempo_restore")
    const before = await tables(pool)
    await pool.end()
    try {
      const backup = await createBackup({
        db: scratch.config,
        journal,
        dataRoot: root,
        backupsRoot: path.join(temp, "backups-0009"),
        projectRoot: process.cwd(),
        deskverseVersion: "DV-007A Phase A test",
        checkProcesses: false,
      })
      expect(backup.manifest.formatVersion).toBe(3)
      expect(backup.manifest.database.migrations.current).toBe(
        "0011_relay_history_recovery",
      )
      expect(backup.manifest.database.tables.tempo_schedules).toBeGreaterThan(0)
      expect(
        backup.manifest.database.tables.tempo_schedule_events,
      ).toBeGreaterThan(0)
      const restoredRoot = path.join(temp, "restored-09")
      await restoreBackup({
        dir: backup.dir,
        target: target.config,
        dataRoot: restoredRoot,
        journal,
      })
      const restored = createPool(target.config, { max: 4 })
      try {
        const after = await tables(restored)
        for (const t of [
          "tempo_settings",
          "tempo_schedules",
          "tempo_schedule_events",
          "approval_decisions",
        ])
          expect(after[t], t).toBe(before[t])
        const active = (
          await restored.query(
            "SELECT id, product_id FROM tempo_schedules WHERE status='scheduled' AND invalidated_at IS NULL AND ticket_id=$1 LIMIT 1",
            [A.ticketId],
          )
        ).rows[0]
        await updateProduct(
          createDatabase(restored),
          A.ticketId,
          active.product_id,
          { notes: "restored edit" },
        )
        expect(
          (
            await restored.query(
              "SELECT invalidation_reason FROM tempo_schedules WHERE id=$1",
              [active.id],
            )
          ).rows[0].invalidation_reason,
        ).toBe("product_inputs_changed")
      } finally {
        await restored.end()
      }
    } finally {
      await target.drop()
      pool = createPool(scratch.config, { max: 12 })
    }
  })
})
