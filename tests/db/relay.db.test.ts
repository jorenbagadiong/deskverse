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
  approveForDemo,
  reviewForDemo,
  seedRelayFixtures,
  type RelayFixture,
} from "../../scripts/relay/fixtures"
import {
  createScratchDatabase,
  databaseUrl,
  type ScratchDatabase,
} from "./helpers"
import { GET as overviewRoute } from "@/app/api/relay/route"
import { POST as prepareRoute } from "@/app/api/relay/publications/route"
import { postTemplate } from "@/lib/relay/text"
import { SIMULATED_LABEL, SIMULATION_REF } from "@/lib/relay/types"
import { approvalEligibility, recordDecision } from "@/server/approvals/store"
import { createBackup, restoreBackup } from "@/server/backup/backup"
import { getPool } from "@/server/db/client"
import { journal } from "@/server/db/journal"
import { migrationsFolder, runMigrations } from "@/server/db/migrations"
import { createPool } from "@/server/db/pool"
import { ticketRenderStorage } from "@/server/pixel/store"
import { packagesRoot } from "@/server/relay/package"
import {
  checkPublication,
  exportPublication,
  packageDownload,
  preparePublication,
  publicationDetail,
  relayCandidate,
  relayOverview,
  savePostText,
  simulatePublication,
} from "@/server/relay/store"
import { reconfirmSchedule, rescheduleSchedule } from "@/server/tempo/store"

/**
 * Relay (DV-007B1) on real PostgreSQL: four real approved, scheduled
 * videos (Pixel MP4 + Vera review + explicit approval, scratch database
 * only), migration 0010 upgrade from a restored populated 0009 backup,
 * pins, packages, idempotency, export, simulation, invalidation, tampering,
 * restart and backup/restore. Temporary media only.
 */

let scratch: ScratchDatabase
let restored09: ScratchDatabase
let restoredBackup: ScratchDatabase
let pool: pg.Pool
let sites: FixtureSites
let temp = ""
let root = ""
let env: Record<string, string>
const saved = { ...process.env }
let fx: RelayFixture[]
const evidence: Record<string, unknown> = {}
const by = (platform: string, nth = 0) =>
  fx.filter((f) => f.platform === platform)[nth]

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

async function counts() {
  return (
    await pool.query(
      "SELECT (SELECT count(*) FROM relay_publications)::int AS p, (SELECT count(*) FROM relay_publication_events)::int AS e, (SELECT count(*) FROM relay_post_texts)::int AS t",
    )
  ).rows[0]
}

async function saveTemplate(f: RelayFixture, body?: string) {
  const live = await approvalEligibility(pool, f.deliverableId, root)
  return savePostText(
    pool,
    {
      requestId: randomUUID(),
      deliverableId: f.deliverableId,
      platform: f.platform,
      body: body ?? postTemplate(live.candidate.snapshot.product.name),
    },
    root,
    { env },
  )
}

async function schedule(f: RelayFixture) {
  return (
    await pool.query("SELECT * FROM tempo_schedules WHERE id = $1", [
      f.scheduleId,
    ])
  ).rows[0]
}

async function prepare(
  f: RelayFixture,
  postTextId: string,
  requestId = randomUUID(),
) {
  const s = await schedule(f)
  return preparePublication(
    pool,
    {
      requestId,
      scheduleId: f.scheduleId,
      expectedScheduleRevision: s.revision,
      postTextId,
      channelId: `demo-${f.platform.replace("_", "-")}`,
    },
    root,
    { env },
  )
}

const act = (
  fn: typeof exportPublication,
  publicationId: string,
  expectedRevision: number,
  requestId = randomUUID(),
  extra: Record<string, unknown> = {},
) =>
  fn(
    pool,
    {
      requestId,
      publicationId,
      expectedRevision,
      // Simulation needs the owner's explicit confirmation (DV-007B2).
      ...(fn === simulatePublication ? { confirmed: true } : {}),
      ...extra,
    },
    root,
    { env },
  )

beforeAll(async () => {
  scratch = await createScratchDatabase("relay")
  restored09 = await createScratchDatabase("relay09")
  restoredBackup = await createScratchDatabase("relayrst")
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "deskverse-relay-db-"))
  root = path.join(temp, "data")
  await fs.mkdir(root)
  env = {
    DESKVERSE_RELAY_DEMO: "1",
    DATABASE_URL: databaseUrl(scratch.config),
    DESKVERSE_DATA_DIR: root,
  }
  // A populated 0009 database first (the state before Relay).
  const folder09 = path.join(temp, "migrations-0009")
  await fs.cp(migrationsFolder(), folder09, { recursive: true })
  const journal09 = { ...journal, entries: journal.entries.slice(0, 10) }
  expect(journal09.entries.at(-1)!.tag).toBe("0009_tempo_scheduling")
  await fs.writeFile(
    path.join(folder09, "meta", "_journal.json"),
    JSON.stringify(journal09),
  )
  pool = createPool(scratch.config, { max: 12 })
  await runMigrations(pool, journal09, folder09)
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
      platforms: ["tiktok", "youtube_shorts"],
    })),
  ]
  // Upgrade evidence: back up the populated 0009 database, restore it and
  // apply 0010 there; every pre-existing table must stay identical.
  await pool.end()
  const backup = await createBackup({
    db: scratch.config,
    journal: journal09,
    dataRoot: root,
    backupsRoot: path.join(temp, "backups09"),
    projectRoot: process.cwd(),
    deskverseVersion: "DV-007B1 test",
    checkProcesses: false,
  })
  const restore = await restoreBackup({
    dir: backup.dir,
    target: restored09.config,
    dataRoot: path.join(temp, "restored-09"),
    journal: journal09,
  })
  evidence.restoredAt = restore.migration
  const rp = createPool(restored09.config, { max: 2 })
  try {
    evidence.before = await tables(rp)
    evidence.applied = await runMigrations(rp, journal, migrationsFolder())
    evidence.after = await tables(rp)
  } finally {
    await rp.end()
  }
  pool = createPool(scratch.config, { max: 12 })
  await runMigrations(pool, journal, migrationsFolder())
  process.env.DATABASE_URL = databaseUrl(scratch.config)
  process.env.DESKVERSE_DATA_DIR = root
}, 1_200_000)

/**
 * Drops a scratch database, retrying while PostgreSQL refuses to terminate
 * a backend owned by another role (seen briefly after a restore, likely a
 * maintenance worker). Logs which backend type blocked, as evidence.
 */
async function dropScratch(db: ScratchDatabase | undefined) {
  if (!db) return
  for (let attempt = 1; ; attempt++) {
    try {
      await db.drop()
      return
    } catch (error) {
      if (!/terminate process/.test(String(error)) || attempt === 10)
        throw error
      const c = createPool(db.config, { max: 1 })
      const who = await c
        .query(
          "SELECT backend_type, coalesce(usename, '') AS usename FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()",
        )
        .then((r) => r.rows)
        .catch(() => [])
        .finally(() => c.end())
      console.warn(
        `[relay test] drop of ${db.config.database} blocked (attempt ${attempt}):`,
        JSON.stringify(who),
      )
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

afterAll(async () => {
  await getPool()
    .end()
    .catch(() => {})
  process.env = saved
  await pool?.end().catch(() => {})
  await sites?.close()
  await dropScratch(scratch)
  await dropScratch(restored09)
  await dropScratch(restoredBackup)
  if (temp) await fs.rm(temp, { recursive: true, force: true })
})

describe("Relay foundation (real PostgreSQL)", () => {
  it("upgrades a restored, populated 0009 database to 0010 without changing existing data", async () => {
    expect(evidence.restoredAt).toBe("0009_tempo_scheduling")
    expect(evidence.applied).toEqual([
      "0010_relay_publications",
      "0011_relay_history_recovery",
    ])
    const before = evidence.before as Record<string, string>
    const after = evidence.after as Record<string, string>
    for (const [t, v] of Object.entries(before)) expect(after[t], t).toBe(v)
    for (const t of [
      "relay_post_texts",
      "relay_publications",
      "relay_publication_events",
      "relay_publication_log",
    ])
      expect(after[t]).toBe(`0:${"d41d8cd98f00b204e9800998ecf8427e"}`)
    const triggers = (
      await pool.query(
        "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'relay%' ORDER BY 1",
      )
    ).rows.map((r) => r.tgname)
    expect(triggers).toEqual([
      "relay_on_schedule_change",
      "relay_post_texts_guard",
      "relay_post_texts_immutable",
      "relay_post_texts_no_truncate",
      "relay_publication_events_immutable",
      "relay_publication_events_no_truncate",
      "relay_publication_log_immutable",
      "relay_publication_log_no_truncate",
      "relay_publications_guard",
      "relay_publications_history",
      "relay_publications_no_delete",
      "relay_publications_no_truncate",
    ])
  })

  it("writes nothing outside demo mode, and reads change nothing", async () => {
    const f = by("tiktok")
    await expect(
      savePostText(
        pool,
        {
          requestId: randomUUID(),
          deliverableId: f.deliverableId,
          platform: "tiktok",
          body: "#ad x",
        },
        root,
        { env: {} },
      ),
    ).rejects.toMatchObject({ status: 403, code: "relay-demo-only" })
    await expect(
      savePostText(
        pool,
        {
          requestId: randomUUID(),
          deliverableId: f.deliverableId,
          platform: "tiktok",
          body: "#ad x",
        },
        root,
        {
          env: {
            ...env,
            DATABASE_URL:
              "postgresql://deskverse_app:x@127.0.0.1:5432/deskverse",
          },
        },
      ),
    ).rejects.toMatchObject({ status: 403 })
    // The route refuses too, with the process environment (no demo flag).
    const r = await prepareRoute(
      new Request("http://127.0.0.1:3000/api/relay/publications", {
        method: "POST",
        headers: { host: "127.0.0.1:3000", "content-type": "application/json" },
        body: JSON.stringify({ requestId: randomUUID() }),
      }),
    )
    expect(r.status).toBe(403)
    const before = await counts()
    const o = await overviewRoute(
      new Request("http://127.0.0.1:3000/api/relay", {
        headers: { host: "127.0.0.1:3000" },
      }),
    )
    expect(o.status).toBe(200)
    const body = await o.json()
    expect(body.mode.demo).toBe(false)
    expect(body.channels).toHaveLength(3)
    expect(body.candidates).toHaveLength(5)
    const foreign = await overviewRoute(
      new Request("http://127.0.0.1:3000/api/relay", {
        headers: { host: "evil.example" },
      }),
    )
    expect(foreign.status).toBe(403)
    await relayCandidate(pool, f.scheduleId, root)
    expect(await counts()).toEqual(before)
  })

  it("saves immutable, validated post-text versions idempotently", async () => {
    const f = by("tiktok")
    await expect(saveTemplate(f, "Just a kettle.")).rejects.toMatchObject({
      status: 400,
    })
    await expect(
      savePostText(
        pool,
        {
          requestId: randomUUID(),
          deliverableId: f.deliverableId,
          platform: "youtube_shorts",
          body: "#ad x",
        },
        root,
        { env },
      ),
    ).rejects.toMatchObject({ code: "wrong-platform" })
    await expect(
      saveTemplate(f, "#ad see https://elsewhere.example/x"),
    ).rejects.toMatchObject({ status: 400 })
    const requestId = randomUUID()
    const body = {
      requestId,
      deliverableId: f.deliverableId,
      platform: "tiktok",
      body: "#ad — I may earn a commission.\nKettle.",
    }
    const v1 = await savePostText(pool, body, root, { env })
    expect(v1.postText.version).toBe(1)
    expect(await savePostText(pool, body, root, { env })).toMatchObject({
      replayed: true,
      postText: { id: v1.postText.id },
    })
    await expect(
      savePostText(pool, { ...body, body: "#ad changed" }, root, { env }),
    ).rejects.toMatchObject({ code: "request-reused" })
    const v2 = await saveTemplate(f)
    expect(v2.postText.version).toBe(2)
    await expect(
      pool.query("UPDATE relay_post_texts SET body = 'x' WHERE id = $1", [
        v1.postText.id,
      ]),
    ).rejects.toThrow()
    await expect(
      pool.query("DELETE FROM relay_post_texts WHERE id = $1", [
        v1.postText.id,
      ]),
    ).rejects.toThrow()
  })

  it("prepares an early package that pins exactly the schedule, approval, video, post text and frozen link", async () => {
    const f = by("tiktok")
    const text = (await saveTemplate(f)).postText
    const s = await schedule(f)
    const live = await approvalEligibility(pool, f.deliverableId, root)
    const requestId = randomUUID()
    const r = await prepare(f, text.id, requestId)
    const p = r.publication
    expect(p).toMatchObject({
      status: "prepared",
      scheduleId: s.id,
      scheduleRevision: s.revision,
      deliverableId: s.deliverable_id,
      deliverableSha256: s.deliverable_sha256,
      decisionId: s.decision_id,
      reviewId: s.review_id,
      reviewChecksum: s.review_checksum,
      postTextId: text.id,
      postTextVersion: text.version,
      postTextChecksum: text.checksum,
      affiliateUrl: live.candidate.snapshot.product.affiliateUrl,
      channelId: "demo-tiktok",
      channelMode: "mock",
      isDemo: true,
    })
    expect(r.event.details.early).toBe(true)
    const dir = path.join(packagesRoot(root), p.id)
    const manifestText = await fs.readFile(
      path.join(dir, "manifest.json"),
      "utf8",
    )
    const manifest = JSON.parse(manifestText)
    expect(manifest).toMatchObject({
      demo: true,
      deliverable: {
        sha256: s.deliverable_sha256,
        version: s.deliverable_version,
      },
      review: {
        id: s.review_id,
        version: s.review_version,
        checksum: s.review_checksum,
      },
      decision: { id: s.decision_id },
      schedule: { id: s.id, revision: s.revision },
      postText: { id: text.id, version: text.version, checksum: text.checksum },
      affiliate: { url: live.candidate.snapshot.product.affiliateUrl },
      platform: "tiktok",
    })
    expect((await fs.readFile(path.join(dir, "post.txt"), "utf8")).trim()).toBe(
      text.body,
    )
    const detail = await publicationDetail(pool, p.id, root)
    expect(detail.integrity.ok).toBe(true)
    expect(detail.files.find((x) => x.name === "video.mp4")!.sha256).toBe(
      s.deliverable_sha256,
    )
    // Replay returns the same package; a second package is refused.
    expect(await prepare(f, text.id, requestId)).toMatchObject({
      replayed: true,
      publication: { id: p.id },
    })
    await expect(prepare(f, text.id)).rejects.toMatchObject({
      code: "already-prepared",
    })
    const other = by("youtube_shorts")
    await expect(prepare(other, text.id)).rejects.toMatchObject({
      code: "wrong-post-text",
    })
  })

  it("exports, then simulates exactly once, never as a real publication", async () => {
    const f = by("tiktok")
    const p = (await relayOverview(pool, { env })).publications.find(
      (x) => x.scheduleId === f.scheduleId,
    )!
    await expect(
      act(simulatePublication, p.id, p.revision),
    ).rejects.toMatchObject({ code: "export-first" })
    const exported = await act(exportPublication, p.id, p.revision)
    expect(exported.publication.status).toBe("exported")
    const again = await act(
      exportPublication,
      p.id,
      exported.publication.revision,
    )
    expect(again.publication.revision).toBe(exported.publication.revision + 1)
    const file = await packageDownload(pool, p.id, "manifest.json", root)
    expect(file.size).toBeGreaterThan(100)
    const requestId = randomUUID()
    const sim = await act(
      simulatePublication,
      p.id,
      again.publication.revision,
      requestId,
    )
    expect(sim.publication).toMatchObject({
      status: "simulated",
      isDemo: true,
      channelMode: "mock",
    })
    expect(sim.publication.simulationRef).toMatch(SIMULATION_REF)
    expect(sim.event.details.label).toBe(SIMULATED_LABEL)
    expect(
      await act(
        simulatePublication,
        p.id,
        again.publication.revision,
        requestId,
      ),
    ).toMatchObject({
      replayed: true,
      publication: { simulationRef: sim.publication.simulationRef },
    })
    await expect(
      act(simulatePublication, p.id, sim.publication.revision),
    ).rejects.toMatchObject({ code: "already-simulated" })
    // The database itself refuses real-publication states and reclassification.
    await expect(
      pool.query(
        "INSERT INTO relay_publication_events (publication_id, revision, kind) VALUES ($1, 99, 'published')",
        [p.id],
      ),
    ).rejects.toThrow()
    for (const sql of [
      "UPDATE relay_publications SET channel_mode = 'official', revision = revision + 1 WHERE id = $1",
      "UPDATE relay_publications SET is_demo = false, revision = revision + 1 WHERE id = $1",
      "UPDATE relay_publications SET status = 'exported', simulation_ref = NULL, revision = revision + 1 WHERE id = $1",
      "UPDATE relay_publication_events SET kind = 'exported' WHERE publication_id = $1",
      "DELETE FROM relay_publications WHERE id = $1",
    ])
      await expect(pool.query(sql, [p.id])).rejects.toThrow()
    // A schedule is simulated once: it leaves Ready to Prepare, and a new
    // package for it is refused.
    const overview = await relayOverview(pool, { env })
    expect(overview.candidates.map((c) => c.schedule.id)).not.toContain(
      f.scheduleId,
    )
    const text = (await saveTemplate(f)).postText
    await expect(prepare(f, text.id)).rejects.toMatchObject({
      code: "already-simulated",
    })
    // A later change to the schedule leaves the simulated record as it was.
    const s = await schedule(f)
    await rescheduleSchedule(
      pool,
      s.id,
      {
        requestId: randomUUID(),
        expectedRevision: s.revision,
        localDate: String(
          s.local_date instanceof Date
            ? s.local_date.toISOString().slice(0, 10)
            : s.local_date,
        ),
        localTime: "18:30",
        timeZone: s.time_zone,
      },
      root,
    )
    expect((await publicationDetail(pool, p.id, root)).publication.status).toBe(
      "simulated",
    )
  })

  it("permanently flags a package when the approved MP4 changes, even after the file is restored", async () => {
    const f = by("youtube_shorts")
    const text = (await saveTemplate(f)).postText
    const p = (await prepare(f, text.id)).publication
    const pixelJob = (
      await pool.query(
        "SELECT pixel_job_id FROM pixel_deliverables WHERE id = $1",
        [f.deliverableId],
      )
    ).rows[0].pixel_job_id
    const file = (await ticketRenderStorage(root).resolveCompletedOutput(
      pixelJob,
    ))!.path
    const original = await fs.readFile(file)
    const mode = (await fs.stat(file)).mode & 0o777
    await fs.chmod(file, 0o600) // Pixel keeps finished MP4s read-only.
    await fs.appendFile(file, Buffer.from([0]))
    await expect(
      act(exportPublication, p.id, p.revision),
    ).rejects.toMatchObject({ code: "package-needs-attention" })
    await fs.writeFile(file, original)
    await fs.chmod(file, mode)
    const after = await publicationDetail(pool, p.id, root)
    expect(after.publication).toMatchObject({
      status: "needs_attention",
      attentionReason: "media_mismatch",
    })
    expect(after.history.map((e) => e.kind)).toEqual([
      "prepared",
      "needs_attention",
    ])
    await expect(
      act(exportPublication, p.id, after.publication.revision),
    ).rejects.toMatchObject({ code: "package-needs-attention" })
    await expect(
      packageDownload(pool, p.id, "video.mp4", root),
    ).rejects.toMatchObject({ status: 409 })
  })

  it("flags open packages when the approval is withdrawn, keeps them flagged after re-approval, and needs a reconfirmed schedule for a new one", async () => {
    const f = by("instagram_reels")
    const text = (await saveTemplate(f)).postText
    const p = (await prepare(f, text.id)).publication
    const live = await approvalEligibility(pool, f.deliverableId, root)
    await recordDecision(
      pool,
      f.deliverableId,
      {
        requestId: randomUUID(),
        expectedDecisionId: live.decision!.id,
        reviewId: live.decision!.review_id,
        kind: "withdrawn",
        notes: "",
        reason: "Relay test",
        checklist: null,
        revision: null,
      },
      root,
    )
    const flagged = await publicationDetail(pool, p.id, root)
    expect(flagged.publication).toMatchObject({
      status: "needs_attention",
      attentionReason: "schedule_invalidated",
    })
    await approveForDemo(pool, root, f.deliverableId)
    expect((await publicationDetail(pool, p.id, root)).publication.status).toBe(
      "needs_attention",
    )
    await expect(prepare(f, text.id)).rejects.toMatchObject({
      code: "schedule-needs-attention",
    })
    const s = await schedule(f)
    const fresh = await approvalEligibility(pool, f.deliverableId, root)
    await reconfirmSchedule(
      pool,
      s.id,
      {
        requestId: randomUUID(),
        expectedRevision: s.revision,
        expectedDecisionId: fresh.decision!.id,
      },
      root,
    )
    const second = (await prepare(f, text.id)).publication
    expect(second.decisionId).toBe(fresh.decision!.id)
    // A new Vera review invalidates the schedule, and with it the open package.
    await reviewForDemo(pool, root, f.ticketId, [
      { productId: f.productId, deliverableId: f.deliverableId },
    ])
    expect(
      (await publicationDetail(pool, second.id, root)).publication,
    ).toMatchObject({
      status: "needs_attention",
      attentionReason: "schedule_invalidated",
    })
  })

  it("records a tampered package file permanently on an explicit check", async () => {
    const f = by("tiktok", 1)
    const text = (await saveTemplate(f)).postText
    const p = (await prepare(f, text.id)).publication
    const post = path.join(packagesRoot(root), p.id, "post.txt")
    const original = await fs.readFile(post)
    await fs.appendFile(post, "edited")
    const checked = await checkPublication(pool, p.id, root, { env })
    expect(checked).toMatchObject({ ok: false, reason: "package_mismatch" })
    await fs.writeFile(post, original)
    expect(
      (await checkPublication(pool, p.id, root, { env })).publication.status,
    ).toBe("needs_attention")
  })

  it("B2: needs explicit confirmation, records notes as demo evidence, and retries a failed simulation safely", async () => {
    const f = by("youtube_shorts", 1)
    const text = (await saveTemplate(f)).postText
    const prepared = (await prepare(f, text.id)).publication
    // The read-only readiness view sees a tampered package without recording it.
    const post = path.join(packagesRoot(root), prepared.id, "post.txt")
    const original = await fs.readFile(post)
    await fs.appendFile(post, "x")
    const before = await counts()
    const tampered = await publicationDetail(pool, prepared.id, root)
    expect(tampered.readiness).toMatchObject({
      valid: false,
      wouldFlag: "package_mismatch",
    })
    expect(await counts()).toEqual(before)
    expect(tampered.publication.status).toBe("prepared")
    await fs.writeFile(post, original)
    const exported = (
      await act(exportPublication, prepared.id, prepared.revision)
    ).publication
    const ready = await publicationDetail(pool, prepared.id, root)
    expect(ready.readiness).toMatchObject({
      valid: true,
      wouldFlag: null,
      postTextIntact: true,
      approval: { eligible: true, current: true, kind: "approved" },
      schedule: { status: "scheduled", ownerTimeZone: "Asia/Manila" },
    })
    // No confirmation, or a false one, or notes with a link: refused, nothing recorded.
    const call = (extra: Record<string, unknown>, requestId = randomUUID()) =>
      simulatePublication(
        pool,
        {
          requestId,
          publicationId: prepared.id,
          expectedRevision: exported.revision,
          ...extra,
        },
        root,
        { env },
      )
    await expect(call({})).rejects.toMatchObject({ status: 400 })
    await expect(call({ confirmed: false })).rejects.toMatchObject({
      status: 400,
    })
    await expect(
      call({
        confirmed: true,
        notes: "posted at https://www.youtube.com/shorts/abc",
      }),
    ).rejects.toMatchObject({ status: 400 })
    // A failed simulated posting step records nothing and leaves the package exported.
    const mid = await counts()
    await expect(
      call({ confirmed: true, demoFailure: true }),
    ).rejects.toMatchObject({
      status: 502,
      code: "simulation-failed",
    })
    expect(await counts()).toEqual(mid)
    const still = await publicationDetail(pool, prepared.id, root)
    expect(still.publication).toMatchObject({
      status: "exported",
      revision: exported.revision,
    })
    // Retry: one completion record, with the owner's notes as synthetic evidence.
    const requestId = randomUUID()
    const done = await call(
      { confirmed: true, notes: "Demo check: caption looked right." },
      requestId,
    )
    expect(done.publication.status).toBe("simulated")
    expect(done.event.details).toMatchObject({
      label: SIMULATED_LABEL,
      adapter: "mock",
      confirmedBy: "owner",
      notes: "Demo check: caption looked right.",
    })
    expect(String(done.event.details.evidence)).toMatch(/not proof of a post/)
    // An interrupted client retries with the same request: replayed, never duplicated.
    expect(
      await call(
        { confirmed: true, notes: "Demo check: caption looked right." },
        requestId,
      ),
    ).toMatchObject({
      replayed: true,
      publication: { simulationRef: done.publication.simulationRef },
    })
    await expect(
      call({ confirmed: true, notes: "changed" }, requestId),
    ).rejects.toMatchObject({
      code: "request-reused",
    })
    await expect(
      simulatePublication(
        pool,
        {
          requestId: randomUUID(),
          publicationId: prepared.id,
          expectedRevision: done.publication.revision,
          confirmed: true,
        },
        root,
        { env },
      ),
    ).rejects.toMatchObject({ code: "already-simulated" })
    const history = (await publicationDetail(pool, prepared.id, root)).history
    expect(history.map((e) => e.kind)).toEqual([
      "prepared",
      "exported",
      "simulated",
    ])
    expect(history.filter((e) => e.kind === "simulated")).toHaveLength(1)
    const overview = await relayOverview(pool, { env })
    expect(overview.counts.simulated).toBeGreaterThanOrEqual(2)
    expect(overview.activity[0]).toMatchObject({
      publicationId: prepared.id,
      kind: "simulated",
    })
  })

  it("survives a restart with history intact", async () => {
    const before = await relayOverview(pool, { env })
    await pool.end()
    pool = createPool(scratch.config, { max: 12 })
    const after = await relayOverview(pool, { env })
    expect(after.publications.map((p) => [p.id, p.status, p.revision])).toEqual(
      before.publications.map((p) => [p.id, p.status, p.revision]),
    )
    for (const p of after.publications) {
      const d = await publicationDetail(pool, p.id, root)
      expect(d.history.at(-1)!.revision).toBe(p.revision)
    }
  })

  it("is included in format-3 backups and keeps its guards after restore", async () => {
    await pool.end()
    const backup = await createBackup({
      db: scratch.config,
      journal,
      dataRoot: root,
      backupsRoot: path.join(temp, "backups10"),
      projectRoot: process.cwd(),
      deskverseVersion: "DV-007B1 test",
      checkProcesses: false,
    })
    pool = createPool(scratch.config, { max: 12 })
    const restore = await restoreBackup({
      dir: backup.dir,
      target: restoredBackup.config,
      dataRoot: path.join(temp, "restored-10"),
      journal,
    })
    expect(restore.migration).toBe("0011_relay_history_recovery")
    const rp = createPool(restoredBackup.config, { max: 2 })
    try {
      const a = await tables(pool)
      const b = await tables(rp)
      for (const t of [
        "relay_post_texts",
        "relay_publications",
        "relay_publication_events",
      ])
        expect(b[t], t).toBe(a[t])
      await expect(
        rp.query("DELETE FROM relay_publication_events"),
      ).rejects.toThrow()
      await expect(
        rp.query("UPDATE relay_publications SET is_demo = false"),
      ).rejects.toThrow()
    } finally {
      await rp.end()
    }
    // Packages are derived files and aren't part of the backup.
    await expect(
      fs.readdir(path.join(temp, "restored-10", "relay")),
    ).rejects.toMatchObject({ code: "ENOENT" })
  })
})
