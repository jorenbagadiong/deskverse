import { randomUUID } from "node:crypto"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"

import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  startFixtureSites,
  type FixtureSites,
} from "../../scripts/scout/fixture-sites"
import { seedVideos } from "../../scripts/vera/fixtures"
import {
  createScratchDatabase,
  databaseUrl,
  type ScratchDatabase,
} from "./helpers"
import { GET } from "@/app/api/office/state/route"
import { handoffsBetween, type OfficeLiveState } from "@/lib/office-live-state"
import { listApprovals } from "@/server/approvals/store"
import { getPool } from "@/server/db/client"
import { journal } from "@/server/db/journal"
import { migrationsFolder, runMigrations } from "@/server/db/migrations"
import { createPool } from "@/server/db/pool"
import { readOfficeRows, readOfficeState } from "@/server/office/state"
import type { Queryable } from "@/server/orchestrator/canonical"
import { errorResponse } from "@/server/tickets/http"

/**
 * GET /api/office/state on real PostgreSQL (DV-002C Phase 2): seeded runs in
 * every relevant state, a database still at migration 0009 (no Relay
 * tables), an empty database, a real video awaiting approval, a stopped
 * server, and proof that the endpoint never writes. Scratch databases only
 * (tests/db/helpers.ts guards).
 */

const LOCAL = "http://127.0.0.1:3000"
const saved = { ...process.env }

let full: ScratchDatabase
let at0009: ScratchDatabase
let empty: ScratchDatabase
let videos: ScratchDatabase
let pool: pg.Pool
let pool0009: pg.Pool
let poolEmpty: pg.Pool
let poolVideos: pg.Pool
let sites: FixtureSites
let temp = ""

const ids = {
  ticketA: "",
  ticketB: "",
  runA: "",
  runB: "",
  scoutRunning: "",
  scoutDone: "",
  quill: "",
  pixel: "",
  vera: "",
}

const request = (headers: Record<string, string> = {}) =>
  new Request(`${LOCAL}/api/office/state`, {
    headers: { host: "127.0.0.1:3000", ...headers },
  })

async function get(headers?: Record<string, string>) {
  const response = await GET(request(headers))
  const text = await response.text()
  return {
    status: response.status,
    headers: response.headers,
    text,
    body: JSON.parse(text) as OfficeLiveState & {
      error?: string
      message?: string
    },
  }
}

async function ticket(db: pg.Pool, title: string) {
  return (
    await db.query(
      "INSERT INTO affiliate_tickets (title) VALUES ($1) RETURNING id, number",
      [title],
    )
  ).rows[0] as { id: string; number: number }
}

async function run(db: pg.Pool, ticketId: string, status = "running") {
  return (
    await db.query(
      `INSERT INTO campaign_runs (ticket_id, ticket_version, request_id, mode, workflow, status, started_at, finished_at)
       VALUES ($1, 1, $2, 'production', 'office-test-v1', $3, now(), CASE WHEN $3 = 'running' THEN NULL ELSE now() END)
       RETURNING id`,
      [ticketId, randomUUID(), status],
    )
  ).rows[0].id as string
}

async function task(
  db: pg.Pool,
  runId: string,
  ticketId: string,
  stage: string,
  status: string,
  extra: { message?: string; kind?: string } = {},
) {
  const running = status === "running"
  const finished = ["completed", "failed", "needs_input"].includes(status)
  return (
    await db.query(
      `INSERT INTO worker_tasks (run_id, ticket_id, stage, status, resource_class, recovery_policy,
         idempotency_key, max_attempts, attempts, lease_owner, lease_expires_at, failure_kind,
         failure_message, started_at, finished_at)
       VALUES ($1, $2, $3, $4, 'general', 'retry', $5, 3, 1,
         CASE WHEN $6 THEN 'office-test-worker' END,
         CASE WHEN $6 THEN now() + interval '1 hour' END,
         $7, $8, now(), CASE WHEN $9 THEN now() END)
       RETURNING id`,
      [
        runId,
        ticketId,
        stage,
        status,
        randomUUID(),
        running,
        extra.kind ?? null,
        extra.message ?? null,
        finished,
      ],
    )
  ).rows[0].id as string
}

async function event(db: pg.Pool, runId: string, taskId: string, type: string) {
  await db.query(
    "INSERT INTO run_events (run_id, task_id, type) VALUES ($1, $2, $3)",
    [runId, taskId, type],
  )
}

async function seed(db: pg.Pool) {
  const a = await ticket(db, "Cordless kettle review")
  const b = await ticket(db, "Standing desk roundup")
  ids.ticketA = a.id
  ids.ticketB = b.id
  ids.runA = await run(db, a.id)
  ids.runB = await run(db, b.id)
  // Scout: one product done, one in progress (progress 1 / 2).
  ids.scoutDone = await task(db, ids.runA, a.id, "scout.research", "completed")
  ids.scoutRunning = await task(db, ids.runA, a.id, "scout.research", "running")
  await db.query(
    `INSERT INTO task_attempts (task_id, attempt_number, worker_id, fence, outcome)
     VALUES ($1, 1, 'office-test-worker', 1, 'running')`,
    [ids.scoutRunning],
  )
  await event(db, ids.runA, ids.scoutRunning, "task_claimed")
  // Quill needs the owner; Pixel is blocked behind that (an owner action).
  ids.quill = await task(db, ids.runA, a.id, "quill.script", "needs_input", {
    kind: "needs_input",
    message: "Choose which research report to use.",
  })
  await event(db, ids.runA, ids.quill, "task_needs_input")
  ids.pixel = await task(db, ids.runA, a.id, "pixel.render", "blocked", {
    kind: "blocked",
    message: "An earlier step for this product didn't succeed.",
  })
  // Vera failed on another ticket.
  ids.vera = await task(db, ids.runB, b.id, "vera.review", "failed", {
    kind: "permanent",
    message: "The QA tools couldn't read the video.",
  })
  await db.query(
    "INSERT INTO ticket_events (ticket_id, type) VALUES ($1, 'marked_ready')",
    [a.id],
  )
  // A worker that can run campaigns, seen just now.
  await db.query(
    `INSERT INTO orchestrator_workers (worker_id, pid, stages, started_at, last_seen_at)
     VALUES ('office-test-worker', 1, ARRAY['scout.research','quill.script','pixel.render','vera.review','campaign.handoffs'], now(), now())`,
  )
}

/** The worker's heartbeat (a running worker refreshes it every few seconds). */
const heartbeat = (db: pg.Pool) =>
  db.query("UPDATE orchestrator_workers SET last_seen_at = now()")

/** Every user table's row count: unchanged by the endpoint. */
async function rowCounts(db: pg.Pool) {
  const tables = (
    await db.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    )
  ).rows.map((r) => r.tablename as string)
  const counts: Record<string, number> = {}
  for (const t of tables)
    counts[t] = (
      await db.query(`SELECT count(*)::int AS n FROM "${t}"`)
    ).rows[0].n
  return counts
}

beforeAll(async () => {
  full = await createScratchDatabase("office")
  at0009 = await createScratchDatabase("office09")
  empty = await createScratchDatabase("officeempty")
  videos = await createScratchDatabase("officevideo")
  pool = createPool(full.config, { max: 4 })
  pool0009 = createPool(at0009.config, { max: 2 })
  poolEmpty = createPool(empty.config, { max: 2 })
  poolVideos = createPool(videos.config, { max: 4 })
  await runMigrations(pool, journal, migrationsFolder())
  await runMigrations(poolVideos, journal, migrationsFolder())

  // A checkout at migration 0009 (Tempo, before Relay).
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "deskverse-office-db-"))
  const folder09 = path.join(temp, "migrations-0009")
  await fs.cp(migrationsFolder(), folder09, { recursive: true })
  const journal09 = { ...journal, entries: journal.entries.slice(0, 10) }
  expect(journal09.entries.at(-1)!.tag).toBe("0009_tempo_scheduling")
  await fs.writeFile(
    path.join(folder09, "meta", "_journal.json"),
    JSON.stringify(journal09),
  )
  await runMigrations(pool0009, journal09, folder09)

  // The full database last: `ids` keeps its rows.
  await seed(pool0009)
  await seed(pool)

  // A real Pixel video awaiting approval (fixture sites, real FFmpeg).
  sites = await startFixtureSites()
  const root = path.join(temp, "data")
  await fs.mkdir(root)
  await seedVideos({
    pool: poolVideos,
    dataRoot: root,
    fixturePort: sites.port,
    count: 1,
  })
}, 900_000)

afterAll(async () => {
  // The app's own pool, if a route test created one.
  process.env.DATABASE_URL = databaseUrl(full.config)
  await getPool()
    .end()
    .catch(() => {})
  process.env = saved
  await pool?.end()
  await pool0009?.end()
  await poolEmpty?.end()
  await poolVideos?.end()
  await sites?.close()
  await full?.drop()
  await at0009?.drop()
  await empty?.drop()
  await videos?.drop()
  if (temp) await fs.rm(temp, { recursive: true, force: true })
})

describe("GET /api/office/state", () => {
  it("without a configured database: the shared 503 shape (the office shows Demo)", async () => {
    delete process.env.DATABASE_URL
    const response = await get()
    expect(response.status).toBe(503)
    expect(response.body.error).toBe("database-unconfigured")
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("refuses requests that don't come from this computer", async () => {
    process.env.DATABASE_URL = databaseUrl(full.config)
    const response = await get({
      origin: "https://example.com",
      "sec-fetch-site": "cross-site",
    })
    expect(response.status).toBe(403)
  })

  it("maps seeded runs: running, needs_input, blocked, failed", async () => {
    process.env.DATABASE_URL = databaseUrl(full.config)
    await heartbeat(pool)
    const { status, body, headers } = await get()
    expect(status).toBe(200)
    expect(headers.get("cache-control")).toBe("no-store")
    expect(body.worker.online).toBe(true)
    expect(body.inbox.pending).toBe(0)
    const { scout, quill, pixel, vera, tempo, relay, ledger } = body.employees
    expect(scout).toMatchObject({
      status: "working",
      rightNow: "Researching AFT-0001 · Cordless kettle review",
      ticket: {
        reference: "AFT-0001",
        title: "Cordless kettle review",
        href: `/tickets/${ids.ticketA}`,
      },
      progress: { count: 1, total: 2, label: "Products done in this run" },
      destination: "desk",
    })
    expect(scout.recent.map((r) => r.message)).toEqual(
      expect.arrayContaining([
        "Started work",
        "Attempt 1 started",
        "Ticket: marked ready",
      ]),
    )
    expect(scout.recent.length).toBeLessThanOrEqual(4)
    expect(quill).toMatchObject({
      status: "waiting",
      needsYou: "Choose which research report to use.",
      destination: "inbox",
    })
    // Blocked behind the owner's input: it waits at the inbox too.
    expect(pixel).toMatchObject({
      status: "waiting",
      needsYou: "An earlier step for this product didn't succeed.",
      destination: "inbox",
    })
    expect(vera).toMatchObject({
      status: "failed",
      ticket: { reference: "AFT-0002" },
    })
    expect(tempo.rightNow).toBe("No posts scheduled")
    expect(relay.rightNow).toBe("No publications yet")
    expect(ledger.rightNow).toBe("Off duty: analytics arrive in DV-008A")
  })

  it("a completion between two reads is a handoff (by event key), then shows as completed", async () => {
    await heartbeat(pool)
    const before = await readOfficeState(pool)
    await pool.query(
      `UPDATE worker_tasks SET status = 'completed', lease_owner = NULL, lease_expires_at = NULL,
         finished_at = now() + interval '1 second', updated_at = now() WHERE id = $1`,
      [ids.scoutRunning],
    )
    const after = await readOfficeState(pool)
    expect(after.employees.scout.status).toBe("completed")
    expect(after.employees.scout.eventKey).toContain(ids.scoutRunning)
    expect(handoffsBetween(before, after)).toEqual(["scout"])
    // A reload (no previous state) never replays it.
    expect(handoffsBetween(null, after)).toEqual([])
    expect(handoffsBetween(after, await readOfficeState(pool))).toEqual([])
  })

  it("a question answered by a newer run on the same ticket stops asking", async () => {
    await heartbeat(pool)
    expect((await readOfficeState(pool)).employees.quill.status).toBe("waiting")
    const rerun = await run(pool, ids.ticketA, "completed")
    const redo = await task(
      pool,
      rerun,
      ids.ticketA,
      "quill.script",
      "completed",
    )
    try {
      const { quill, pixel } = (await readOfficeState(pool)).employees
      expect(quill.status).not.toBe("waiting")
      expect(quill.needsYou).toBeNull()
      // Pixel's blocked task had no newer run, so it still waits.
      expect(pixel.status).toBe("waiting")
    } finally {
      await pool.query("DELETE FROM worker_tasks WHERE id = $1", [redo])
      await pool.query("DELETE FROM campaign_runs WHERE id = $1", [rerun])
    }
    expect((await readOfficeState(pool)).employees.quill.status).toBe("waiting")
  })

  it("worker offline (not seen for 15 s): the pipeline idles in its offices", async () => {
    await pool.query(
      "UPDATE orchestrator_workers SET last_seen_at = now() - interval '1 minute'",
    )
    const state = await readOfficeState(pool)
    expect(state.worker.online).toBe(false)
    for (const id of ["scout", "quill", "pixel", "vera"] as const) {
      expect(state.employees[id].status).toBe("idle")
      expect(state.employees[id].destination).toBe("desk")
    }
    await pool.query("UPDATE orchestrator_workers SET last_seen_at = now()")
    expect((await readOfficeState(pool)).worker.online).toBe(true)
  })

  it("a database at migration 0009 (no Relay tables) degrades Relay only", async () => {
    expect(
      (
        await pool0009.query(
          "SELECT to_regclass('public.relay_publications') AS t",
        )
      ).rows[0].t,
    ).toBe(null)
    await heartbeat(pool0009)
    const state = await readOfficeState(pool0009)
    expect(state.employees.relay).toMatchObject({
      status: "idle",
      rightNow: "Publishing isn't set up on this database yet",
    })
    expect(state.employees.tempo.rightNow).toBe("No posts scheduled")
    expect(state.employees.quill.status).toBe("waiting")
  })

  it("an empty database (no tables at all) never throws", async () => {
    const state = await readOfficeState(poolEmpty)
    expect(state.worker.online).toBe(false)
    expect(state.inbox.pending).toBe(0)
    expect(state.employees.scout.rightNow).toBe(
      "Campaign tables aren't set up on this database yet",
    )
  })

  it("a video awaiting approval: the inbox count matches the Approval Inbox's pending list", async () => {
    const listed = await listApprovals(poolVideos, {
      offset: 0,
      status: "pending",
      platform: "",
      search: "",
    })
    const state = await readOfficeState(poolVideos)
    expect(listed.items.length).toBe(1)
    expect(state.inbox.pending).toBe(listed.items.length)
    expect(state.employees.vera.rightNow).toBe(
      "1 video waiting for your approval",
    )
    expect(state.employees.vera.eventKey).toContain(listed.items[0].id)
  })

  it("a stopped database: the shared 503 shape", async () => {
    const stopped = new pg.Pool({
      host: "127.0.0.1",
      port: 1,
      user: "nobody",
      database: "nothing",
      connectionTimeoutMillis: 2_000,
    })
    stopped.on("error", () => {})
    const error = await readOfficeState(stopped).catch((e: unknown) => e)
    await stopped.end()
    const response = errorResponse(error)
    expect(response.status).toBe(503)
    expect((await response.json()).error).toBe("database-unavailable")
  })
})

describe("the office endpoint is read-only", () => {
  it("issues only SELECT statements", async () => {
    const statements: string[] = []
    const client = await pool.connect()
    try {
      const recorder: Queryable = {
        query: (text: string, values?: unknown[]) => {
          statements.push(text)
          return client.query(text, values)
        },
      }
      await readOfficeRows(recorder)
    } finally {
      client.release()
    }
    expect(statements.length).toBeGreaterThan(5)
    // A handful of bounded queries, never one per employee.
    expect(statements.length).toBeLessThan(15)
    for (const sql of statements)
      expect(sql.trim()).toMatch(/^(SELECT|WITH)\b/i)
  })

  it("works on sessions where PostgreSQL refuses every write, and changes nothing", async () => {
    const readOnly = new pg.Pool({
      ...full.config,
      max: 2,
      options: "-c default_transaction_read_only=on",
    })
    readOnly.on("error", () => {})
    try {
      // The guard bites: a write on these sessions fails.
      await expect(
        readOnly.query("INSERT INTO affiliate_tickets (title) VALUES ('nope')"),
      ).rejects.toMatchObject({ code: "25006" })
      const before = await rowCounts(pool)
      const state = await readOfficeState(readOnly)
      expect(state.employees.quill.status).toBe("waiting")
      expect(await rowCounts(pool)).toEqual(before)
    } finally {
      await readOnly.end()
    }
  })

  it("p50 / p95 time and payload size on the seeded database", async () => {
    process.env.DATABASE_URL = databaseUrl(full.config)
    await get() // warm up
    const times: number[] = []
    let bytes = 0
    for (let i = 0; i < 200; i++) {
      const started = performance.now()
      const response = await get()
      times.push(performance.now() - started)
      bytes = Buffer.byteLength(response.text)
    }
    times.sort((a, b) => a - b)
    const p50 = times[Math.floor(times.length * 0.5)]
    const p95 = times[Math.floor(times.length * 0.95)]
    console.log(
      `[office] GET /api/office/state: p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, payload ${bytes} bytes`,
    )
    expect(p95).toBeLessThan(250)
    expect(bytes).toBeLessThan(16_384)
  })
})
