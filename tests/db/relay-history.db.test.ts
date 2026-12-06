import { createHash, randomUUID } from "node:crypto"
import { execFile } from "node:child_process"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

import type pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  startFixtureSites,
  type FixtureSites,
} from "../../scripts/scout/fixture-sites"
import {
  seedRelayFixtures,
  type RelayFixture,
} from "../../scripts/relay/fixtures"
import {
  createScratchDatabase,
  databaseUrl,
  type ScratchDatabase,
} from "./helpers"
import { POST as rebuildRoute } from "@/app/api/relay/publications/[publicationId]/rebuild/route"
import { POST as retractRoute } from "@/app/api/relay/publications/[publicationId]/retract/route"
import { GET as historyRoute } from "@/app/api/relay/history/route"
import { NO_FILTERS } from "@/lib/relay/history"
import { postTemplate } from "@/lib/relay/text"
import {
  PACKAGE_FILES,
  RETRACTED_SIMULATED_LABEL,
  statusLabel,
} from "@/lib/relay/types"
import { approvalEligibility } from "@/server/approvals/store"
import {
  createBackup,
  relayBackupSummary,
  restoreBackup,
  verifyBackup,
} from "@/server/backup/backup"
import { getPool } from "@/server/db/client"
import { journal } from "@/server/db/journal"
import { migrationsFolder, runMigrations } from "@/server/db/migrations"
import { createPool } from "@/server/db/pool"
import { readOfficeState } from "@/server/office/state"
import { ticketRenderStorage } from "@/server/pixel/store"
import { packagesRoot } from "@/server/relay/package"
import {
  checkPublication,
  exportPublication,
  listPublications,
  packageDownload,
  preparePublication,
  publicationDetail,
  rebuildAll,
  rebuildDryRun,
  rebuildPublication,
  relayOverview,
  retractPublication,
  savePostText,
  simulatePublication,
} from "@/server/relay/store"

/**
 * Relay history and recovery (DV-007B3) on real PostgreSQL: migration 0011
 * applied on top of a populated 0010 database with B2 rows intact, the
 * append-only log, persisted failed simulation attempts (replay and
 * request-ID conflicts), retraction from every state, the history guard,
 * byte-identical package rebuilds (and refusals), backup and restore at
 * 0011 and 0010, `yarn relay:rebuild`, the history list, and the 0009 /
 * 0010 read-only behaviour. Scratch databases and temporary media only.
 */

const run = promisify(execFile)
// Evidence collected in beforeAll; its exact shapes are asserted below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any
const LOCAL = "http://127.0.0.1:3000"

let scratch: ScratchDatabase
let restored10: ScratchDatabase
let restored11: ScratchDatabase
let at09: ScratchDatabase
let pool: pg.Pool
let sites: FixtureSites
let temp = ""
let root = ""
let env: Record<string, string>
const saved = { ...process.env }
let fx: RelayFixture[]
const evidence: Record<string, unknown> = {}
type Pkg = { id: string; revision: number; fixture: RelayFixture }
const pk: Record<string, Pkg> = {}

const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex")

async function tables(db: pg.Pool) {
  const names = (
    await db.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1",
    )
  ).rows.map((r) => r.tablename as string)
  const out: Record<string, string> = {}
  for (const n of names)
    out[n] = (
      await db.query(
        `SELECT count(*) || ':' || md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS v FROM "${n}" x`,
      )
    ).rows[0].v
  return out
}

async function hashesOf(dataRoot: string, id: string) {
  const dir = path.join(packagesRoot(dataRoot), id)
  const out: Record<string, string> = {}
  for (const f of PACKAGE_FILES)
    out[f] = sha(await fs.readFile(path.join(dir, f)))
  return out
}

const exists = (dataRoot: string, id: string) =>
  fs
    .stat(path.join(packagesRoot(dataRoot), id))
    .then(() => true)
    .catch(() => false)

async function row(id: string, db: pg.Pool = pool) {
  return (
    await db.query("SELECT * FROM relay_publications WHERE id = $1", [id])
  ).rows[0]
}

async function eventKinds(id: string) {
  return (
    await pool.query(
      "SELECT kind FROM relay_publication_events WHERE publication_id = $1 ORDER BY revision",
      [id],
    )
  ).rows.map((r) => r.kind as string)
}

async function logRows(id: string, db: pg.Pool = pool) {
  return (
    await db.query(
      "SELECT * FROM relay_publication_log WHERE publication_id = $1 ORDER BY created_at, id",
      [id],
    )
  ).rows
}

async function saveTemplate(f: RelayFixture) {
  const live = await approvalEligibility(pool, f.deliverableId, root)
  return savePostText(
    pool,
    {
      requestId: randomUUID(),
      deliverableId: f.deliverableId,
      platform: f.platform,
      body: postTemplate(live.candidate.snapshot.product.name),
    },
    root,
    { env },
  )
}

async function prepare(f: RelayFixture): Promise<Pkg> {
  const { postText } = await saveTemplate(f)
  const s = (
    await pool.query("SELECT revision FROM tempo_schedules WHERE id = $1", [
      f.scheduleId,
    ])
  ).rows[0]
  const { publication } = await preparePublication(
    pool,
    {
      requestId: randomUUID(),
      scheduleId: f.scheduleId,
      expectedScheduleRevision: s.revision,
      postTextId: postText.id,
      channelId: `demo-${f.platform.replace("_", "-")}`,
    },
    root,
    { env },
  )
  return { id: publication.id, revision: publication.revision, fixture: f }
}

const act = (
  fn: typeof exportPublication | typeof simulatePublication,
  p: { id: string },
  expectedRevision: number,
  requestId = randomUUID(),
  extra: Record<string, unknown> = {},
) =>
  fn(
    pool,
    {
      requestId,
      publicationId: p.id,
      expectedRevision,
      ...(fn === simulatePublication ? { confirmed: true } : {}),
      ...extra,
    },
    root,
    { env },
  )

async function exported(f: RelayFixture): Promise<Pkg> {
  const p = await prepare(f)
  const { publication } = await act(exportPublication, p, p.revision)
  return { ...p, revision: publication.revision }
}

const retract = (
  p: { id: string },
  revision: number,
  reason = "Not wanted any more.",
  extra: Record<string, unknown> = {},
) =>
  retractPublication(
    pool,
    {
      requestId: randomUUID(),
      publicationId: p.id,
      expectedRevision: revision,
      reason,
      confirmed: true,
      ...extra,
    },
    { env },
  )

const rebuild = (id: string, requestId = randomUUID()) =>
  rebuildPublication(pool, { requestId, publicationId: id }, root, { env })

async function raw(sql: string, params: unknown[] = []) {
  try {
    await pool.query(sql, params)
    return null
  } catch (error) {
    return error as { message: string; code?: string }
  }
}

function journalUpTo(tag: string) {
  const entries = journal.entries.slice(
    0,
    journal.entries.findIndex((e) => e.tag === tag) + 1,
  )
  return { ...journal, entries }
}

async function oldFolder(label: string, tag: string) {
  const folder = path.join(temp, `migrations-${label}`)
  await fs.cp(migrationsFolder(), folder, { recursive: true })
  const j = journalUpTo(tag)
  expect(j.entries.at(-1)!.tag).toBe(tag)
  await fs.writeFile(
    path.join(folder, "meta", "_journal.json"),
    JSON.stringify(j),
  )
  return { folder, journal: j }
}

async function dropScratch(db: ScratchDatabase | undefined) {
  if (!db) return
  for (let attempt = 1; ; attempt++) {
    try {
      await db.drop()
      return
    } catch (error) {
      if (!/terminate process/.test(String(error)) || attempt === 10)
        throw error
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

const req = (
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) =>
  new Request(`${LOCAL}${url}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      host: "127.0.0.1:3000",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeAll(async () => {
  scratch = await createScratchDatabase("relayb3")
  restored10 = await createScratchDatabase("relayb3r10")
  restored11 = await createScratchDatabase("relayb3r11")
  at09 = await createScratchDatabase("relayb309")
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "deskverse-relay-b3-"))
  root = path.join(temp, "data")
  await fs.mkdir(root)
  env = {
    DESKVERSE_RELAY_DEMO: "1",
    DATABASE_URL: databaseUrl(scratch.config),
    DESKVERSE_DATA_DIR: root,
  }
  // A database still at 0009, and one at 0010 (the owner's state, and B2's).
  const m09 = await oldFolder("0009", "0009_tempo_scheduling")
  const p09 = createPool(at09.config, { max: 2 })
  try {
    await runMigrations(p09, m09.journal, m09.folder)
    evidence.at09 = {
      overview: await relayOverview(p09, { env }),
      history: await listPublications(p09, NO_FILTERS, 0, { env }),
      dryRun: await rebuildDryRun(p09, root),
      office: (await readOfficeState(p09, root)).employees.relay,
      retract: await retractPublication(
        p09,
        {
          requestId: randomUUID(),
          publicationId: randomUUID(),
          expectedRevision: 1,
          reason: "x",
          confirmed: true,
        },
        { env: { ...env, DATABASE_URL: databaseUrl(at09.config) } },
      ).catch((e: unknown) => e),
    }
  } finally {
    await p09.end()
  }
  const m10 = await oldFolder("0010", "0010_relay_publications")
  pool = createPool(scratch.config, { max: 12 })
  await runMigrations(pool, m10.journal, m10.folder)
  sites = await startFixtureSites()
  fx = [
    ...(await seedRelayFixtures({
      pool,
      dataRoot: root,
      fixturePort: sites.port,
    })),
    ...(await seedRelayFixtures({
      pool,
      dataRoot: root,
      fixturePort: sites.port,
    })),
  ]
  // B2-era rows, written at 0010: a prepared, an exported and a simulated package.
  pk.a1 = await prepare(fx[0])
  pk.a2 = await exported(fx[1])
  const a3 = await exported(fx[2])
  const { publication: simulated } = await act(
    simulatePublication,
    a3,
    a3.revision,
  )
  pk.a3 = { ...a3, revision: simulated.revision }
  evidence.hashes = {
    a1: await hashesOf(root, pk.a1.id),
    a2: await hashesOf(root, pk.a2.id),
    a3: await hashesOf(root, pk.a3.id),
  }
  // What a database at 0010 (without the log) shows.
  evidence.at10 = {
    overview: await relayOverview(pool, { env }),
    history: await listPublications(pool, NO_FILTERS, 0, { env }),
    detail: await publicationDetail(pool, pk.a3.id, root),
    office: (await readOfficeState(pool, root)).employees.relay,
  }
  // A 0010 backup still restores (and then migrates to 0011).
  await pool.end()
  const backup10 = await createBackup({
    db: scratch.config,
    journal: m10.journal,
    dataRoot: root,
    backupsRoot: path.join(temp, "backups10"),
    projectRoot: process.cwd(),
    deskverseVersion: "DV-007B3 test (0010)",
    checkProcesses: false,
  })
  const restore10 = await restoreBackup({
    dir: backup10.dir,
    target: restored10.config,
    dataRoot: path.join(temp, "restored-10"),
    journal: m10.journal,
  })
  evidence.restored10At = restore10.migration
  evidence.backup10Summary = await relayBackupSummary(backup10.dir)
  const r10 = createPool(restored10.config, { max: 2 })
  try {
    evidence.r10Before = await tables(r10)
    evidence.r10Applied = await runMigrations(r10, journal, migrationsFolder())
    evidence.r10After = await tables(r10)
  } finally {
    await r10.end()
  }
  // The same upgrade on the populated database itself.
  pool = createPool(scratch.config, { max: 12 })
  evidence.before = await tables(pool)
  evidence.applied = await runMigrations(pool, journal, migrationsFolder())
  evidence.after = await tables(pool)
  process.env.DATABASE_URL = databaseUrl(scratch.config)
  process.env.DESKVERSE_DATA_DIR = root
  process.env.DESKVERSE_RELAY_DEMO = "1"
}, 1_800_000)

afterAll(async () => {
  await getPool()
    .end()
    .catch(() => {})
  process.env = saved
  await pool?.end().catch(() => {})
  await sites?.close()
  for (const db of [scratch, restored10, restored11, at09])
    await dropScratch(db)
  if (temp) await fs.rm(temp, { recursive: true, force: true })
})

describe("migration 0011 (real PostgreSQL)", () => {
  it("applies on top of a populated 0010 database and rewrites no existing row", () => {
    expect(evidence.applied).toEqual(["0011_relay_history_recovery"])
    const before = evidence.before as Record<string, string>
    const after = evidence.after as Record<string, string>
    for (const [t, v] of Object.entries(before)) expect(after[t], t).toBe(v)
    // …and adds only the (empty) log table.
    expect(Object.keys(after).filter((t) => !(t in before))).toEqual([
      "relay_publication_log",
    ])
    expect(after.relay_publication_log).toBe(
      `0:d41d8cd98f00b204e9800998ecf8427e`,
    )
    // B2's three packages are intact and keep their files.
    expect(before.relay_publications.startsWith("3:")).toBe(true)
  })

  it("a 0010 backup still restores, then migrates to 0011 with its data unchanged", () => {
    expect(evidence.restored10At).toBe("0010_relay_publications")
    expect(evidence.r10Applied).toEqual(["0011_relay_history_recovery"])
    const before = evidence.r10Before as Record<string, string>
    const after = evidence.r10After as Record<string, string>
    for (const [t, v] of Object.entries(before)) expect(after[t], t).toBe(v)
    // The 0010 backup's Relay line: 3 packages, no log table yet.
    expect(evidence.backup10Summary).toMatchObject({
      present: true,
      packages: 3,
      logEntries: null,
    })
  })

  it("adds the log's triggers and constraints; the event history rule is unchanged", async () => {
    const triggers = (
      await pool.query(
        "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = 'relay_publication_log'::regclass ORDER BY 1",
      )
    ).rows.map((r) => r.tgname)
    expect(triggers).toEqual([
      "relay_publication_log_immutable",
      "relay_publication_log_no_truncate",
    ])
    const constraints = (
      await pool.query(
        "SELECT conname FROM pg_constraint WHERE conrelid = 'relay_publication_log'::regclass ORDER BY 1",
      )
    ).rows.map((r) => r.conname)
    expect(constraints).toEqual(
      expect.arrayContaining([
        "relay_publication_log_kind_check",
        "relay_publication_log_message_check",
        "relay_publication_log_request_check",
        "relay_publication_log_details_check",
        "relay_publication_log_request_id_unique",
      ]),
    )
    // The events table still allows exactly one event per revision.
    expect(
      (
        await pool.query(
          "SELECT 1 FROM pg_constraint WHERE conname = 'relay_publication_events_revision_unique'",
        )
      ).rowCount,
    ).toBe(1)
  })
})

describe("the append-only log", () => {
  it("refuses update, delete and truncate; accepts well-formed entries only", async () => {
    const p = pk.a2
    const ok = await raw(
      `INSERT INTO relay_publication_log (publication_id, kind, code, message, request_id, request_hash)
       VALUES ($1, 'package_rebuilt', 'package-rebuilt', 'test entry', $2, $3)`,
      [p.id, randomUUID(), "a".repeat(64)],
    )
    expect(ok).toBeNull()
    for (const sql of [
      "UPDATE relay_publication_log SET message = 'x'",
      "DELETE FROM relay_publication_log",
      "TRUNCATE relay_publication_log",
    ])
      expect((await raw(sql))?.message, sql).toMatch(
        /immutable|can't|integrity|truncat/i,
      )
    // Bad kind, empty message, an over-long message and a failed attempt
    // without a request ID are all refused.
    for (const [kind, message, requestId] of [
      ["published", "x", null],
      ["package_rebuilt", "", null],
      ["package_rebuilt", "x".repeat(501), null],
      ["simulation_failed", "x", null],
    ] as const)
      expect(
        (
          await raw(
            `INSERT INTO relay_publication_log (publication_id, kind, code, message, request_id, request_hash)
             VALUES ($1, $2, 'c', $3, $4, $5)`,
            [p.id, kind, message, requestId, requestId ? "a".repeat(64) : null],
          )
        )?.code,
      ).toBe("23514")
    expect((await logRows(p.id)).length).toBe(1)
  })
})

describe("failed simulation attempts are persisted", () => {
  it("logs the failure, leaves the package exported at the same revision, and replays it", async () => {
    pk.b1 = await exported(fx[3])
    const before = {
      events: await eventKinds(pk.b1.id),
      revision: (await row(pk.b1.id)).revision,
    }
    const requestId = randomUUID()
    const failing = () =>
      act(simulatePublication, pk.b1, pk.b1.revision, requestId, {
        demoFailure: true,
      })
    await expect(failing()).rejects.toMatchObject({
      status: 502,
      code: "simulation-failed",
    })
    const logged = await logRows(pk.b1.id)
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({
      kind: "simulation_failed",
      code: "simulation-failed",
      request_id: requestId,
    })
    expect(logged[0].message).toMatch(/demo failure/)
    expect(logged[0].message.length).toBeLessThanOrEqual(500)
    // Status, revision and the event history are untouched.
    const after = await row(pk.b1.id)
    expect(after.status).toBe("exported")
    expect(after.revision).toBe(before.revision)
    expect(await eventKinds(pk.b1.id)).toEqual(before.events)
    // The same request replays its logged failure: no second entry.
    await expect(failing()).rejects.toMatchObject({
      status: 502,
      code: "simulation-failed",
    })
    expect(await logRows(pk.b1.id)).toHaveLength(1)
    // The same ID with a different payload (or another operation) is refused.
    await expect(
      act(simulatePublication, pk.b1, pk.b1.revision, requestId, {
        demoFailure: true,
        notes: "different",
      }),
    ).rejects.toMatchObject({ status: 409, code: "request-reused" })
    await expect(
      act(exportPublication, pk.b1, pk.b1.revision, requestId),
    ).rejects.toMatchObject({ status: 409, code: "request-reused" })
    expect(await logRows(pk.b1.id)).toHaveLength(1)
  })

  it("shows on the office's Relay employee until the retry succeeds", async () => {
    const waiting = (await readOfficeState(pool, root)).employees.relay
    expect(waiting).toMatchObject({
      status: "waiting",
      needsYou: "Simulated posting failed: retry from Relay",
      destination: "inbox",
    })
    expect(waiting.rightNow).toContain("simulated posting failed")
  })

  it("keeps the package retryable: a second attempt can succeed and the timeline keeps both", async () => {
    const { publication } = await act(
      simulatePublication,
      pk.b1,
      pk.b1.revision,
    )
    pk.b1.revision = publication.revision
    expect(publication.status).toBe("simulated")
    expect(await eventKinds(pk.b1.id)).toEqual([
      "prepared",
      "exported",
      "simulated",
    ])
    expect(await logRows(pk.b1.id)).toHaveLength(1)
    // One merged timeline, newest first: the retry, the failure, the export…
    const { timeline } = await publicationDetail(pool, pk.b1.id, root)
    expect(timeline.map((t) => t.kind)).toEqual([
      "simulated",
      "simulation_failed",
      "exported",
      "prepared",
    ])
    expect(timeline[1]).toMatchObject({
      source: "log",
      tone: "danger",
      revision: null,
    })
    expect(
      timeline.every(
        (t) => t.shortRequestId === null || t.shortRequestId.length === 8,
      ),
    ).toBe(true)
    // The failed attempt no longer shows as waiting on the office.
    expect((await readOfficeState(pool, root)).employees.relay.status).not.toBe(
      "waiting",
    )
  })

  it("lists the failed attempt in the dashboard's recent activity", async () => {
    const { activity } = await relayOverview(pool, { env })
    expect(activity.map((a) => a.kind)).toContain("simulation_failed")
    expect(activity.length).toBeLessThanOrEqual(20)
    // Newest first.
    const times = activity.map((a) => Date.parse(a.at))
    expect(times).toEqual([...times].sort((a, b) => b - a))
  })
})

describe("retraction", () => {
  it("retracts from prepared, exported and simulated; the simulated one reads as a retracted simulation", async () => {
    const schedulesBefore = (
      await pool.query(
        "SELECT id, revision, status, updated_at FROM tempo_schedules ORDER BY id",
      )
    ).rows
    // prepared (a B2-era row)
    const r1 = await retract(pk.a1, pk.a1.revision, "Wrong caption — redo it.")
    expect(r1.publication).toMatchObject({
      status: "retracted",
      simulationRef: null,
    })
    expect(r1.event).toMatchObject({
      kind: "retracted",
      reason: "Wrong caption — redo it.",
      revision: pk.a1.revision + 1,
    })
    expect(r1.event.requestId).toBeTruthy()
    // exported
    const r2 = await retract(pk.a2, pk.a2.revision)
    expect(r2.publication.status).toBe("retracted")
    // simulated: keeps its DEMO-SIM reference, and its own label
    const r3 = await retract(
      pk.a3,
      pk.a3.revision,
      "Posted to the wrong demo channel.",
    )
    expect(r3.publication.status).toBe("retracted")
    expect(r3.publication.simulationRef).toMatch(/^DEMO-SIM-/)
    expect(statusLabel(r3.publication)).toBe(RETRACTED_SIMULATED_LABEL)
    expect(r3.event.details).toMatchObject({
      from: "simulated",
      label: RETRACTED_SIMULATED_LABEL,
    })
    for (const p of [pk.a1, pk.a2, pk.a3])
      pk[`${Object.keys(pk).find((k) => pk[k] === p)}`].revision += 1
    // Every revision has its single matching event (the history guard held).
    expect(await eventKinds(pk.a3.id)).toEqual([
      "prepared",
      "exported",
      "simulated",
      "retracted",
    ])
    // Retracting doesn't touch any Tempo schedule.
    const schedulesAfter = (
      await pool.query(
        "SELECT id, revision, status, updated_at FROM tempo_schedules ORDER BY id",
      )
    ).rows
    expect(schedulesAfter).toEqual(schedulesBefore)
  })

  it("refuses a retracted package a second time, and from needs attention", async () => {
    await expect(retract(pk.a1, pk.a1.revision)).rejects.toMatchObject({
      status: 409,
      code: "already-retracted",
    })
    // A package flagged Needs Attention (a missing file found by Check).
    const p = await exported(fx[4])
    pk.b2 = p
    const dir = path.join(packagesRoot(root), p.id)
    await fs.rm(path.join(dir, "post.txt"))
    const checked = await checkPublication(pool, p.id, root, { env })
    expect(checked.ok).toBe(false)
    const flagged = await row(p.id)
    expect(flagged.status).toBe("needs_attention")
    await expect(retract(p, flagged.revision)).rejects.toMatchObject({
      status: 409,
      code: "package-needs-attention",
    })
    // Restore the folder so later steps can still rebuild around it.
    await fs.rm(dir, { recursive: true, force: true })
    pk.b2.revision = flagged.revision
  })

  it("refuses a stale revision with 409, then succeeds with the current one", async () => {
    // A fresh package on A1's schedule (retraction freed it): prepare again.
    const again = await prepare(fx[0])
    expect(again.id).not.toBe(pk.a1.id)
    pk.a1b = again
    const { publication } = await act(exportPublication, again, again.revision)
    await expect(retract(again, again.revision)).rejects.toMatchObject({
      status: 409,
      code: "stale-package",
    })
    expect((await row(again.id)).status).toBe("exported")
    pk.a1b.revision = publication.revision
    const done = await retract(again, publication.revision, "Changed my mind.")
    expect(done.publication.status).toBe("retracted")
    pk.a1b.revision = done.publication.revision
  })

  it("validates the reason and the confirmation, and writes nothing outside demo mode", async () => {
    const p = await prepare(fx[0])
    pk.a1c = p
    const bad = (reason: unknown, extra: Record<string, unknown> = {}) =>
      retract(p, p.revision, reason as string, extra)
    await expect(bad("")).rejects.toMatchObject({ status: 400 })
    await expect(bad("   ")).rejects.toMatchObject({ status: 400 })
    await expect(bad("x".repeat(501))).rejects.toMatchObject({ status: 400 })
    await expect(bad("see https://example.test/post")).rejects.toMatchObject({
      status: 400,
    })
    await expect(bad("see www.example.test")).rejects.toMatchObject({
      status: 400,
    })
    await expect(bad("fine", { confirmed: false })).rejects.toMatchObject({
      status: 400,
    })
    await expect(bad("fine", { confirmed: undefined })).rejects.toMatchObject({
      status: 400,
    })
    await expect(bad("fine", { extra: 1 })).rejects.toMatchObject({
      status: 400,
    })
    expect((await row(p.id)).status).toBe("prepared")
    await expect(
      retractPublication(
        pool,
        {
          requestId: randomUUID(),
          publicationId: p.id,
          expectedRevision: p.revision,
          reason: "ok",
          confirmed: true,
        },
        { env: {} },
      ),
    ).rejects.toMatchObject({ status: 403, code: "relay-demo-only" })
    // A replay with the same request ID returns the recorded retraction.
    const requestId = randomUUID()
    const body = {
      requestId,
      publicationId: p.id,
      expectedRevision: p.revision,
      reason: "Replay me.",
      confirmed: true,
    }
    const first = await retractPublication(pool, body, { env })
    const again = await retractPublication(pool, body, { env })
    expect(again.replayed).toBe(true)
    expect(again.event.id).toBe(first.event.id)
    await expect(
      retractPublication(pool, { ...body, reason: "Other." }, { env }),
    ).rejects.toMatchObject({ status: 409, code: "request-reused" })
    pk.a1c.revision = first.publication.revision
  })

  it("refuses downloads for retracted packages; their files may stay on disk", async () => {
    expect(await exists(root, pk.a3.id)).toBe(true)
    await expect(
      packageDownload(pool, pk.a3.id, "video.mp4", root),
    ).rejects.toMatchObject({ status: 409, code: "package-retracted" })
    await expect(
      exportPublication(
        pool,
        {
          requestId: randomUUID(),
          publicationId: pk.a3.id,
          expectedRevision: pk.a3.revision,
        },
        root,
        { env },
      ),
    ).rejects.toMatchObject({ status: 409, code: "package-retracted" })
    // The package detail says why, and offers no retraction.
    const detail = await publicationDetail(pool, pk.a3.id, root)
    expect(detail.retraction.refusal).toMatch(/already retracted/)
  })

  it("the database itself keeps retracted and needs_attention final, and 'published' impossible", async () => {
    const needs = await row(pk.b2.id)
    expect(needs.status).toBe("needs_attention")
    const move = (id: string, to: string, revision: number) =>
      raw(
        "UPDATE relay_publications SET status = $2, revision = $3 WHERE id = $1",
        [id, to, revision],
      )
    expect(
      (await move(pk.b2.id, "retracted", needs.revision + 1))?.message,
    ).toMatch(/can't change from needs_attention to retracted/)
    const done = await row(pk.a3.id)
    for (const to of ["exported", "simulated", "prepared", "needs_attention"])
      expect(
        (await move(pk.a3.id, to, done.revision + 1))?.message,
        to,
      ).toMatch(/can't change from retracted/)
    expect(await move(pk.a3.id, "published", done.revision + 1)).not.toBeNull()
    expect((await row(pk.a3.id)).status).toBe("retracted")
    // A simulation reference can't be added to a package that wasn't simulated.
    expect(
      (
        await raw(
          "UPDATE relay_publications SET simulation_ref = $2, revision = revision + 1 WHERE id = $1",
          [pk.a2.id, `DEMO-SIM-${randomUUID()}`],
        )
      )?.message,
    ).toBeTruthy()
  })

  it("the history guard still requires exactly one matching event per revision", async () => {
    const p = await prepare(fx[0])
    pk.a1d = p
    const attempt = async (insertEvent: string | null) => {
      const c = await pool.connect()
      try {
        await c.query("BEGIN")
        await c.query(
          "UPDATE relay_publications SET status = 'retracted', revision = revision + 1 WHERE id = $1",
          [p.id],
        )
        if (insertEvent)
          await c.query(
            `INSERT INTO relay_publication_events (publication_id, revision, kind, reason, request_id, request_hash)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              p.id,
              p.revision + 1,
              insertEvent,
              insertEvent === "retracted" ? "x" : null,
              randomUUID(),
              "b".repeat(64),
            ],
          )
        await c.query("COMMIT")
        return null
      } catch (error) {
        await c.query("ROLLBACK").catch(() => {})
        return error as Error
      } finally {
        c.release()
      }
    }
    expect((await attempt(null))?.message).toMatch(/no matching history event/)
    expect((await attempt("exported"))?.message).toMatch(
      /no matching history event/,
    )
    expect((await row(p.id)).status).toBe("prepared")
    expect(await attempt("retracted")).toBeNull()
    const retracted = await row(p.id)
    expect(retracted.status).toBe("retracted")
    pk.a1d.revision = retracted.revision
  })

  it("the route enforces the local-only guard, the body and demo mode", async () => {
    const p = await prepare(fx[2])
    pk.a3b = p
    const ctx = { params: Promise.resolve({ publicationId: p.id }) } as never
    const body = {
      requestId: randomUUID(),
      expectedRevision: p.revision,
      reason: "Via the route.",
      confirmed: true,
    }
    const foreign = await retractRoute(
      req(`/api/relay/publications/${p.id}/retract`, body, {
        origin: "https://example.com",
        "sec-fetch-site": "cross-site",
      }),
      ctx,
    )
    expect(foreign.status).toBe(403)
    const smuggled = await retractRoute(
      req(`/api/relay/publications/${p.id}/retract`, {
        ...body,
        publicationId: p.id,
      }),
      ctx,
    )
    expect(smuggled.status).toBe(400)
    const ok = await retractRoute(
      req(`/api/relay/publications/${p.id}/retract`, body),
      ctx,
    )
    expect(ok.status).toBe(200)
    expect((await ok.json()).publication.status).toBe("retracted")
    expect(ok.headers.get("cache-control")).toBe("no-store")
    pk.a3b.revision += 1
  })
})

describe("history list", () => {
  it("filters by status, channel, platform, date range and search", async () => {
    const all = await listPublications(pool, NO_FILTERS, 0, { env })
    expect(all.installed && all.logInstalled).toBe(true)
    expect(all.items.length).toBeGreaterThanOrEqual(8)
    const times = all.items.map((i) => Date.parse(i.createdAt))
    expect(times).toEqual([...times].sort((a, b) => b - a))
    const only = async (patch: Partial<typeof NO_FILTERS>) =>
      (await listPublications(pool, { ...NO_FILTERS, ...patch }, 0, { env }))
        .items
    const retracted = await only({ status: "retracted" })
    expect(retracted.length).toBeGreaterThanOrEqual(5)
    expect(retracted.every((i) => i.status === "retracted")).toBe(true)
    expect(
      (await only({ status: "needs_attention" })).map((i) => i.id),
    ).toEqual([pk.b2.id])
    expect((await only({ status: "simulated" })).map((i) => i.id)).toEqual([
      pk.b1.id,
    ])
    const tiktok = await only({ channel: "demo-tiktok", platform: "tiktok" })
    expect(tiktok.length).toBeGreaterThan(0)
    expect(tiktok.every((i) => i.channelId === "demo-tiktok")).toBe(true)
    expect(
      await only({ channel: "demo-tiktok", platform: "youtube_shorts" }),
    ).toEqual([])
    // Dates (UTC, inclusive): today finds everything, other days nothing.
    const today = new Date().toISOString().slice(0, 10)
    expect((await only({ from: today, to: today })).length).toBe(
      all.items.length,
    )
    expect(await only({ from: "2999-01-01" })).toEqual([])
    expect(await only({ to: "2000-01-01" })).toEqual([])
    // Text search: a ticket number, and the product name (case-insensitive).
    const one = all.items.find((i) => i.id === pk.b1.id)!
    const ref = `AFT-${String(one.display!.ticketNumber).padStart(4, "0")}`
    expect((await only({ search: ref })).map((i) => i.id)).toContain(pk.b1.id)
    expect(
      (await only({ search: ref.toLowerCase() })).map((i) => i.id),
    ).toContain(pk.b1.id)
    expect((await only({ search: "steelboil" })).length).toBe(all.items.length)
    expect(await only({ search: "no such product" })).toEqual([])
    // Failed attempts and rebuilds are counted per package.
    expect(all.items.find((i) => i.id === pk.b1.id)).toMatchObject({
      failedAttempts: 1,
      rebuilds: 0,
    })
  })

  it("answers over HTTP with the same pagination pattern, and validates the query", async () => {
    const ok = await historyRoute(
      req("/api/relay/history?status=retracted&offset=0"),
    )
    expect(ok.status).toBe(200)
    const body = await ok.json()
    expect(body.hasMore).toBe(false)
    expect(
      body.items.every((i: { status: string }) => i.status === "retracted"),
    ).toBe(true)
    for (const bad of [
      "?status=published",
      "?channel=demo-real",
      "?platform=twitter",
      "?from=2026-13-45",
      "?from=2026-12-31&to=2026-01-01",
      "?offset=-1",
      "?offset=10001",
      "?bogus=1",
      "?status=exported&status=prepared",
    ])
      expect(
        (await historyRoute(req(`/api/relay/history${bad}`))).status,
        bad,
      ).toBe(400)
    expect(
      (
        await historyRoute(
          req("/api/relay/history", undefined, {
            origin: "https://example.com",
            "sec-fetch-site": "cross-site",
          }),
        )
      ).status,
    ).toBe(403)
  })
})

describe("rebuilding package files", () => {
  it("rebuilds a package byte for byte after its files are gone; status and revision unchanged", async () => {
    pk.r1 = await exported(fx[5])
    const original = await hashesOf(root, pk.r1.id)
    const before = await row(pk.r1.id)
    const detailOk = await publicationDetail(pool, pk.r1.id, root)
    expect(detailOk.filesState).toBe("intact")
    expect(detailOk.rebuild.available).toBe(false)
    // Files lost (as after restoring a backup).
    await fs.rm(path.join(packagesRoot(root), pk.r1.id), { recursive: true })
    const gone = await publicationDetail(pool, pk.r1.id, root)
    expect(gone.filesState).toBe("missing")
    expect(gone.rebuild).toMatchObject({ available: true, outcome: "rebuild" })
    // The office counts it as needing a rebuild.
    const office = (await readOfficeState(pool, root)).employees.relay
    expect(office.rightNow).toMatch(/1 package needs rebuilding/)
    // Downloads fail until it's rebuilt.
    await expect(
      packageDownload(pool, pk.r1.id, "video.mp4", root),
    ).rejects.toMatchObject({
      status: 409,
    })
    const requestId = randomUUID()
    const done = await rebuild(pk.r1.id, requestId)
    expect(done.rebuilt).toBe(true)
    expect(done.log).toMatchObject({
      kind: "package_rebuilt",
      code: "package-rebuilt",
    })
    expect(await hashesOf(root, pk.r1.id)).toEqual(original)
    const after = await row(pk.r1.id)
    expect(after.status).toBe(before.status)
    expect(after.revision).toBe(before.revision)
    expect(after.package_sha256).toBe(before.package_sha256)
    expect(await eventKinds(pk.r1.id)).toEqual(["prepared", "exported"])
    expect(
      (await packageDownload(pool, pk.r1.id, "video.mp4", root)).size,
    ).toBeGreaterThan(0)
    // Replay: the same request returns the logged result; nothing new is logged.
    const replay = await rebuild(pk.r1.id, requestId)
    expect(replay.replayed).toBe(true)
    expect(await logRows(pk.r1.id)).toHaveLength(1)
    // Intact files: nothing to rebuild.
    await expect(rebuild(pk.r1.id)).rejects.toMatchObject({
      status: 409,
      code: "nothing-to-rebuild",
    })
    // The rebuild shows in the package's timeline.
    const { timeline } = await publicationDetail(pool, pk.r1.id, root)
    expect(timeline[0]).toMatchObject({ kind: "package_rebuilt", tone: "ok" })
    expect(
      (await readOfficeState(pool, root)).employees.relay.rightNow,
    ).not.toMatch(/rebuilding/)
  })

  it("is independent of the clock: the manifest's preparation time comes from the record", async () => {
    const dir = path.join(packagesRoot(root), pk.r1.id)
    const manifest = JSON.parse(
      await fs.readFile(path.join(dir, "manifest.json"), "utf8"),
    )
    const record = (
      await pool.query(
        "SELECT details->'manifestInputs' AS m FROM relay_publication_events WHERE publication_id = $1 AND kind = 'prepared'",
        [pk.r1.id],
      )
    ).rows[0].m
    expect(manifest.preparedAt).toBe(record.preparedAt)
    expect(manifest.schedule.ownerTimeZone).toBe(record.ownerTimeZone)
    expect(manifest.schedule.quotaDate).toBe(record.quotaDate)
  })

  it("only logs a rebuild of a retracted package; it never moves it", async () => {
    // pk.a3 is a retracted simulation; its files are deleted and rebuilt.
    const original = evidence.hashes as Record<string, Record<string, string>>
    await fs.rm(path.join(packagesRoot(root), pk.a3.id), { recursive: true })
    const before = await row(pk.a3.id)
    const done = await rebuild(pk.a3.id)
    expect(done.publication.status).toBe("retracted")
    expect((await row(pk.a3.id)).revision).toBe(before.revision)
    expect(await hashesOf(root, pk.a3.id)).toEqual(original.a3)
    expect((await logRows(pk.a3.id)).map((l) => l.kind)).toEqual([
      "package_rebuilt",
    ])
    // Still never downloadable.
    await expect(
      packageDownload(pool, pk.a3.id, "post.txt", root),
    ).rejects.toMatchObject({
      code: "package-retracted",
    })
  })

  it("refuses a package that needs attention, and a legacy package with no preparation record", async () => {
    await expect(rebuild(pk.b2.id)).rejects.toMatchObject({
      status: 409,
      code: "package-needs-attention",
    })
    // Emulate a B2-era package: its `prepared` event has no manifest inputs.
    await pool.query(
      "ALTER TABLE relay_publication_events DISABLE TRIGGER relay_publication_events_immutable",
    )
    await pool.query(
      "UPDATE relay_publication_events SET details = details - 'manifestInputs' WHERE publication_id = $1 AND kind = 'prepared'",
      [pk.a2.id],
    )
    await pool.query(
      "ALTER TABLE relay_publication_events ENABLE TRIGGER relay_publication_events_immutable",
    )
    await fs.rm(path.join(packagesRoot(root), pk.a2.id), { recursive: true })
    const detail = await publicationDetail(pool, pk.a2.id, root)
    expect(detail.rebuild.outcome).toBe("unrecoverable")
    expect(detail.rebuild.problems[0]).toMatch(
      /before preparation times were recorded/,
    )
    const status = (await row(pk.a2.id)).status
    await expect(rebuild(pk.a2.id)).rejects.toMatchObject({
      status: 409,
      code: "package-unrecoverable",
    })
    // Retracted: logged as failed, status unchanged, nothing flagged.
    expect((await row(pk.a2.id)).status).toBe(status)
    expect((await logRows(pk.a2.id)).map((l) => l.kind)).toEqual([
      "package_rebuilt", // the hand-written row from the immutability test
      "package_rebuild_failed",
    ])
    expect(await exists(root, pk.a2.id)).toBe(false)
  })

  it("rebuild writes nothing outside demo mode; the route guards it", async () => {
    const p = pk.r1
    await fs.rm(path.join(packagesRoot(root), p.id), { recursive: true })
    await expect(
      rebuildPublication(
        pool,
        { requestId: randomUUID(), publicationId: p.id },
        root,
        {
          env: {},
        },
      ),
    ).rejects.toMatchObject({ status: 403, code: "relay-demo-only" })
    expect(await exists(root, p.id)).toBe(false)
    const ctx = { params: Promise.resolve({ publicationId: p.id }) } as never
    const foreign = await rebuildRoute(
      req(
        `/api/relay/publications/${p.id}/rebuild`,
        { requestId: randomUUID() },
        {
          origin: "https://example.com",
          "sec-fetch-site": "cross-site",
        },
      ),
      ctx,
    )
    expect(foreign.status).toBe(403)
    const ok = await rebuildRoute(
      req(`/api/relay/publications/${p.id}/rebuild`, {
        requestId: randomUUID(),
      }),
      ctx,
    )
    expect(ok.status).toBe(200)
    expect((await ok.json()).rebuilt).toBe(true)
    expect(await exists(root, p.id)).toBe(true)
  })
})

describe("backup and restore at 0011, then relay:rebuild", () => {
  it("includes the log in a format-3 backup, restores it, and rebuilds the packages", async () => {
    // Some package files are gone on purpose (a2: legacy record) — the rest
    // are captured so the rebuilt bytes can be compared.
    const ids = {
      a1: pk.a1.id,
      a3: pk.a3.id,
      b1: pk.b1.id,
      r1: pk.r1.id,
    }
    const original: Record<string, Record<string, string>> = {}
    for (const [k, id] of Object.entries(ids))
      original[k] = await hashesOf(root, id)
    const sourceLog = (await tables(pool)).relay_publication_log
    await getPool()
      .end()
      .catch(() => {})
    await pool.end()
    const backup = await createBackup({
      db: scratch.config,
      journal,
      dataRoot: root,
      backupsRoot: path.join(temp, "backups11"),
      projectRoot: process.cwd(),
      deskverseVersion: "DV-007B3 test (0011)",
      checkProcesses: false,
    })
    expect(backup.manifest.formatVersion).toBe(3)
    expect(backup.manifest.database.migrations.current).toBe(
      "0011_relay_history_recovery",
    )
    // The new table travels in the dump and its row count is in the manifest.
    expect(
      backup.manifest.database.tables.relay_publication_log,
    ).toBeGreaterThanOrEqual(4)
    expect(await verifyBackup(backup.dir)).toEqual([])
    const summary = await relayBackupSummary(backup.dir)
    expect(summary.present).toBe(true)
    expect(summary.packages).toBe(
      await (async () => {
        const c = createPool(scratch.config, { max: 1 })
        try {
          return (
            await c.query("SELECT count(*)::int AS n FROM relay_publications")
          ).rows[0].n as number
        } finally {
          await c.end()
        }
      })(),
    )
    // a2 has no preparation record and b2 needs attention: not rebuildable.
    expect(summary.notRebuildable).toBeGreaterThanOrEqual(2)
    expect(summary.reasons).toMatchObject({
      "needs attention": 1,
      "no preparation record": 1,
    })
    expect(summary.rebuildable).toBe(summary.packages - summary.notRebuildable)

    const restoredRoot = path.join(temp, "restored-11")
    const restore = await restoreBackup({
      dir: backup.dir,
      target: restored11.config,
      dataRoot: restoredRoot,
      journal,
    })
    expect(restore.migration).toBe("0011_relay_history_recovery")
    const rp = createPool(restored11.config, { max: 3 })
    try {
      // The log restored exactly; package files did not (derived data).
      expect((await tables(rp)).relay_publication_log).toBe(sourceLog)
      for (const id of Object.values(ids))
        expect(await exists(restoredRoot, id)).toBe(false)
      const restoredEnv = {
        DESKVERSE_RELAY_DEMO: "1",
        DATABASE_URL: databaseUrl(restored11.config),
        DESKVERSE_DATA_DIR: restoredRoot,
      }
      // The dry run lists what would be rebuilt and changes nothing.
      const dry = await rebuildDryRun(rp, restoredRoot)
      expect(dry.installed).toBe(true)
      expect(dry.plan.counts.rebuild).toBe(summary.rebuildable)
      expect(dry.plan.counts.unrecoverable).toBe(1)
      expect(dry.plan.counts.needsAttention).toBe(1)
      for (const id of Object.values(ids))
        expect(await exists(restoredRoot, id)).toBe(false)
      // `yarn relay:rebuild` (the real CLI): dry run first, then --apply.
      const cli = async (args: string[]) =>
        run(
          path.join(process.cwd(), "node_modules", ".bin", "tsx"),
          [
            "--import",
            "./scripts/server-only-hook.mjs",
            "scripts/relay/rebuild.ts",
            ...args,
          ],
          {
            cwd: process.cwd(),
            env: {
              NODE_ENV: "test",
              PATH: process.env.PATH,
              HOME: process.env.HOME,
              ...restoredEnv,
            },
          },
        ).then(
          (r) => ({ code: 0, out: r.stdout }),
          (e: { code?: number; stdout?: string }) => ({
            code: e.code ?? 1,
            out: e.stdout ?? "",
          }),
        )
      const dryCli = await cli([])
      expect(dryCli.code).toBe(0)
      expect(dryCli.out).toContain("would rebuild")
      expect(dryCli.out).toContain("Dry run: nothing was changed")
      expect(await exists(restoredRoot, ids.b1)).toBe(false)
      const applied = await cli(["--apply"])
      // One package (a2) can't be rebuilt, so the command exits 1 — loudly.
      expect(applied.code).toBe(1)
      expect(applied.out).toMatch(
        /FAILED .*before preparation times were recorded/,
      )
      for (const [k, id] of Object.entries(ids)) {
        if (k === "a2") continue
        expect(await exists(restoredRoot, id), k).toBe(true)
        expect(await hashesOf(restoredRoot, id), k).toEqual(original[k])
      }
      // Downloadable again (b1 is simulated, r1 exported); a3 stays retracted.
      expect(
        (await packageDownload(rp, ids.b1, "video.mp4", restoredRoot)).size,
      ).toBeGreaterThan(0)
      expect(
        (await packageDownload(rp, ids.r1, "post.txt", restoredRoot)).size,
      ).toBeGreaterThan(0)
      await expect(
        packageDownload(rp, ids.a3, "post.txt", restoredRoot),
      ).rejects.toMatchObject({
        code: "package-retracted",
      })
      // Statuses are unchanged by rebuilding; the log records each outcome.
      const statuses = (
        await rp.query("SELECT id, status FROM relay_publications")
      ).rows
      expect(statuses.find((s) => s.id === ids.b1)!.status).toBe("simulated")
      expect(statuses.find((s) => s.id === ids.r1)!.status).toBe("exported")
      expect((await logRows(ids.r1, rp)).map((l) => l.kind)).toContain(
        "package_rebuilt",
      )
      // Rebuilding again: nothing left to do, and the guard is the same.
      const again = await rebuildDryRun(rp, restoredRoot)
      expect(again.plan.counts.rebuild).toBe(0)
      await expect(
        rebuildAll(rp, restoredRoot, { env: {} }),
      ).rejects.toMatchObject({ code: "relay-demo-only" })
      evidence.restoredEnv = restoredEnv
    } finally {
      await rp.end()
      pool = createPool(scratch.config, { max: 12 })
    }
  }, 600_000)
})

describe("a rebuild that can't reproduce the bytes", () => {
  it("flags an open package package_unrecoverable when a pin no longer verifies", async () => {
    const p = await prepare(fx[4])
    pk.u1 = p
    await fs.rm(path.join(packagesRoot(root), p.id), { recursive: true })
    // The approved MP4 changes on disk: its SHA-256 pin no longer verifies.
    const d = (
      await pool.query(
        "SELECT pixel_job_id FROM pixel_deliverables WHERE id = $1",
        [fx[4].deliverableId],
      )
    ).rows[0]
    const file = await ticketRenderStorage(root).resolveCompletedOutput(
      d.pixel_job_id,
    )
    const original = await fs.readFile(file!.path)
    await fs.chmod(file!.path, 0o644)
    await fs.appendFile(file!.path, Buffer.from([0]))
    try {
      const detail = await publicationDetail(pool, p.id, root)
      expect(detail.rebuild.outcome).toBe("unrecoverable")
      const before = await row(p.id)
      await expect(rebuild(p.id)).rejects.toMatchObject({
        status: 409,
        code: "package-unrecoverable",
      })
      const after = await row(p.id)
      expect(after).toMatchObject({
        status: "needs_attention",
        attention_reason: "package_unrecoverable",
        revision: before.revision + 1,
      })
      // Through the normal event path: one needs_attention event at the new revision.
      expect(await eventKinds(p.id)).toEqual(["prepared", "needs_attention"])
      const log = await logRows(p.id)
      expect(log.map((l) => l.kind)).toEqual(["package_rebuild_failed"])
      expect(log[0].details).toMatchObject({ flagged: true })
      expect(await exists(root, p.id)).toBe(false)
      // Needs attention is final: no second attempt, no retraction.
      await expect(rebuild(p.id)).rejects.toMatchObject({
        code: "package-needs-attention",
      })
      await expect(retract(p, after.revision)).rejects.toMatchObject({
        code: "package-needs-attention",
      })
      // The office shows the flagged package.
      expect((await readOfficeState(pool, root)).employees.relay.status).toBe(
        "waiting",
      )
    } finally {
      await fs.writeFile(file!.path, original)
    }
  })

  it("only logs the failure for a simulated package; it is never moved", async () => {
    // b1 is simulated; its video pin breaks, its files go missing.
    await fs.rm(path.join(packagesRoot(root), pk.b1.id), { recursive: true })
    const d = (
      await pool.query(
        "SELECT pixel_job_id FROM pixel_deliverables WHERE id = $1",
        [fx[3].deliverableId],
      )
    ).rows[0]
    const file = await ticketRenderStorage(root).resolveCompletedOutput(
      d.pixel_job_id,
    )
    const original = await fs.readFile(file!.path)
    await fs.chmod(file!.path, 0o644)
    await fs.appendFile(file!.path, Buffer.from([1]))
    try {
      const before = await row(pk.b1.id)
      await expect(rebuild(pk.b1.id)).rejects.toMatchObject({
        status: 409,
        code: "package-unrecoverable",
      })
      const after = await row(pk.b1.id)
      expect(after.status).toBe("simulated")
      expect(after.revision).toBe(before.revision)
      expect(await eventKinds(pk.b1.id)).toEqual([
        "prepared",
        "exported",
        "simulated",
      ])
      const kinds = (await logRows(pk.b1.id)).map((l) => l.kind)
      expect(kinds).toEqual(["simulation_failed", "package_rebuild_failed"])
    } finally {
      await fs.writeFile(file!.path, original)
    }
    // With the video restored, the same package rebuilds (a later attempt).
    const ok = await rebuild(pk.b1.id)
    expect(ok.rebuilt).toBe(true)
    expect((await row(pk.b1.id)).status).toBe("simulated")
  })
})

describe("history pagination", () => {
  it("pages 20 at a time and says whether there are more", async () => {
    const f = fx[4]
    // Free the schedule (b2's package is flagged, not open) and add packages.
    for (let i = 0; i < 21; i++) {
      const p = await prepare(f)
      await retract(p, p.revision, `Bulk ${i}`)
    }
    const first = await listPublications(pool, NO_FILTERS, 0, { env })
    expect(first.items).toHaveLength(20)
    expect(first.hasMore).toBe(true)
    const second = await listPublications(pool, NO_FILTERS, 20, { env })
    expect(second.items.length).toBeGreaterThan(0)
    expect(second.hasMore).toBe(false)
    const ids = new Set([...first.items, ...second.items].map((i) => i.id))
    expect(ids.size).toBe(first.items.length + second.items.length)
    const last = await listPublications(pool, NO_FILTERS, 10_000, { env })
    expect(last.items).toEqual([])
    expect(last.hasMore).toBe(false)
  }, 300_000)
})

describe("databases at 0009 and 0010 stay read-only and clean", () => {
  it("0009 (the owner's state): no Relay tables, nothing throws, writes are refused", () => {
    const e = evidence.at09 as Record<string, Loose>
    expect(e.overview).toMatchObject({
      installed: false,
      publications: [],
      activity: [],
    })
    expect(e.history).toMatchObject({
      installed: false,
      items: [],
      hasMore: false,
    })
    expect(e.dryRun).toMatchObject({ installed: false })
    expect(e.office.rightNow).toBe(
      "Publishing isn't set up on this database yet",
    )
    expect(e.retract).toMatchObject({
      status: 503,
      code: "relay-not-installed",
    })
  })

  it("0010 without 0011: history, detail and the office degrade cleanly", () => {
    const e = evidence.at10 as Record<string, Loose>
    expect(e.overview.installed).toBe(true)
    expect(e.overview.counts).toEqual({
      prepared: 1,
      exported: 1,
      simulated: 1,
      needs_attention: 0,
      retracted: 0,
    })
    expect(e.overview.activity.length).toBeGreaterThan(0)
    expect(
      e.overview.activity.every(
        (a: { source: string }) => a.source === "event",
      ),
    ).toBe(true)
    expect(e.history).toMatchObject({ installed: true, logInstalled: false })
    expect(e.history.items).toHaveLength(3)
    expect(
      e.history.items.every(
        (i: { failedAttempts: number }) => i.failedAttempts === 0,
      ),
    ).toBe(true)
    expect(e.detail.timeline.map((t: { kind: string }) => t.kind)).toEqual([
      "simulated",
      "exported",
      "prepared",
    ])
    expect(e.office.rightNow).toMatch(
      /^Publications: 1 prepared, 1 exported, 1 simulated/,
    )
  })
})
