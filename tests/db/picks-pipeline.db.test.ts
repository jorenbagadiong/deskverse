import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import type pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  FIXTURE_PRODUCTS,
  startFixtureSites,
  type FixtureSites,
} from "../../scripts/scout/fixture-sites"
import { journal } from "@/server/db/journal"
import { migrationsFolder, runMigrations } from "@/server/db/migrations"
import {
  createDatabase,
  createPool,
  type DeskverseDatabase,
} from "@/server/db/pool"
import { createRegistry } from "@/server/orchestrator/workflows"
import { Worker } from "@/server/orchestrator/worker"
import { createQuillHandler } from "@/server/quill/handler"
import { latestScripts } from "@/server/quill/latest"
import { readQuillConfig } from "@/server/quill/ollama"
import { readScoutConfig } from "@/server/scout/config"
import { createScoutHandler } from "@/server/scout/handler"
import { testNetwork } from "@/server/scout/net/test-network"
import { applyPickAction } from "@/server/scout/picks-approve"
import { advanceApprovedPicks } from "@/server/scout/picks-pipeline"
import { loadDecisions, saveTrendScan } from "@/server/scout/picks-store"
import { recordAsset } from "@/server/tickets/repository"

import { createScratchDatabase, type ScratchDatabase } from "./helpers"

/**
 * Higgsfield workflow on real PostgreSQL (scratch database, fixture
 * sites): approving a top pick marks its ticket Ready and starts Scout;
 * when Scout's report is in, Quill starts by itself; the script and its
 * Higgsfield shot list then show in the office's Quill window.
 */

let scratch: ScratchDatabase
let pool: pg.Pool
let db: DeskverseDatabase
let sites: FixtureSites
let root = ""

beforeAll(async () => {
  scratch = await createScratchDatabase("picks")
  pool = createPool(scratch.config, { max: 10 })
  await runMigrations(pool, journal, migrationsFolder())
  db = createDatabase(pool)
  sites = await startFixtureSites()
  root = await mkdtemp(path.join(os.tmpdir(), "dv-picks-"))
})
afterAll(async () => {
  await pool?.end()
  await sites?.close()
  await scratch?.drop()
  if (root) await rm(root, { recursive: true, force: true })
})

const product = (
  name: string,
  url: string | null,
  details: string | null = null,
) => ({
  name,
  source: "tiktok_shop",
  url,
  market: "PH",
  pricePhp: 899,
  angle: "kitchen_hacks",
  affiliate: { available: true, commissionXtra: false, ratePercent: 10 },
  signals: { sold: 9000, rank: 1 },
  notes: null,
  details,
})

async function until<T>(
  check: () => Promise<T | null>,
  timeoutMs = 60_000,
): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error("timed out")
    await sleep(100)
  }
}

describe("approving a top pick starts the work", () => {
  it("goes Ready → Scout → Quill by itself, once", async () => {
    const kettle = FIXTURE_PRODUCTS.kettle
    const view = await saveTrendScan(root, [
      product(kettle.name, kettle.references[0].url),
      product("Folding dish rack", null),
    ])
    const keyOf = (name: string) =>
      [...view.list!.picks, ...view.list!.reserve].find(
        (p) => p.candidate.name === name,
      )!.candidate.key
    const kettleKey = keyOf(kettle.name)
    const rackKey = keyOf("Folding dish rack")

    const off = { researchAvailable: false }
    const on = { researchAvailable: true }
    await applyPickAction(db, root, {
      action: "approve",
      key: kettleKey,
      affiliateUrl: kettle.affiliateUrl,
    })
    await applyPickAction(db, root, {
      action: "approve",
      key: rackKey,
      affiliateUrl: "https://go.affiliate.example/track?id=rack",
    })

    // Research switched off: the ticket is Ready, nothing else starts.
    const first = await advanceApprovedPicks(db, pool, root, off)
    expect(first[kettleKey].stage).toBe("research-off")
    const decision = (await loadDecisions(root))[kettleKey]
    if (decision?.status !== "approved") throw new Error("not approved")
    const ticketId = decision.ticketId
    expect(
      (
        await pool.query("SELECT status FROM affiliate_tickets WHERE id = $1", [
          ticketId,
        ])
      ).rows[0].status,
    ).toBe("ready")

    // Research on: Scout starts, once; the pick without a product page waits.
    const second = await advanceApprovedPicks(db, pool, root, on)
    expect(second[kettleKey].stage).toBe("researching")
    expect(second[rackKey].stage).toBe("needs-reference")
    const again = await advanceApprovedPicks(db, pool, root, on)
    expect(again[kettleKey]).toEqual(second[kettleKey])
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM campaign_runs WHERE ticket_id = $1",
          [ticketId],
        )
      ).rows[0].n,
    ).toBe(1)

    // The worker runs Scout, then (on its own loop) starts Quill.
    const worker = new Worker({
      pool,
      registry: createRegistry({
        verification: false,
        production: [
          createScoutHandler({
            config: readScoutConfig({
              DESKVERSE_SCOUT_RETRIEVAL: "on",
              DESKVERSE_SCOUT_HOST_INTERVAL_MS: "0",
            }),
            network: testNetwork({ port: sites.port }),
          }),
          createQuillHandler({ pool, config: readQuillConfig({}) }),
        ],
      }),
      leaseMs: 3_000,
      pollMs: 50,
      tickMs: 500,
      log: () => {},
      onTick: async () => {
        await advanceApprovedPicks(db, pool, root, on)
      },
    }).start()
    try {
      const ready = await until(async () => {
        const p = (await advanceApprovedPicks(db, pool, root, on))[kettleKey]
        if (p.stage === "research-stopped" || p.stage === "script-stopped")
          throw new Error(p.message)
        return p.stage === "script-ready" ? p : null
      })
      expect(ready.stage).toBe("script-ready")
    } finally {
      await worker.stop()
    }
    const runs = (
      await pool.query(
        "SELECT workflow FROM campaign_runs WHERE ticket_id = $1 ORDER BY created_at",
        [ticketId],
      )
    ).rows.map((r) => r.workflow)
    expect(runs).toEqual(["scout-research-v1", "quill-script-v1"])

    // The office's Quill window shows it, with the Higgsfield shot list.
    const latest = await latestScripts(pool)
    expect(latest.scripts).toHaveLength(1)
    expect(latest.scripts[0].ticketNumber).toMatch(/^AFT-\d+/)
    expect(latest.script?.integrity).toBe("verified")
    expect(latest.script?.document.higgsfield?.shots.length).toBe(
      latest.script?.document.scenes.length,
    )
    expect(latest.video).toBeNull()
    expect(latest.scripts[0].videoStatus).toBe("none")

    // The owner uploads the Higgsfield MP4: a landscape one needs a fix,
    // then a vertical one replaces it and the pick says "Video uploaded".
    const productId = latest.script!.document.productId
    const upload = (width: number, height: number) =>
      recordAsset(
        db,
        ticketId,
        productId,
        {
          id: randomUUID(),
          kind: "video",
          mimeType: "video/mp4",
          extension: "mp4",
          byteSize: 1_000,
          sha256: "0".repeat(64),
          width,
          height,
          durationMs: 20_000,
          originalName: "higgsfield.mp4",
        },
        { imagesPerProduct: 10, videosPerProduct: 5, maxTicketBytes: 1e9 },
      )
    await upload(1920, 1080)
    const wide = (await advanceApprovedPicks(db, pool, root, on))[kettleKey]
    expect(wide.stage).toBe("video-ready")
    if (wide.stage === "video-ready")
      expect(wide.problems.join(" ")).toMatch(/not vertical 9:16/)
    await sleep(20)
    await upload(1080, 1920)
    const tall = (await advanceApprovedPicks(db, pool, root, on))[kettleKey]
    expect(tall).toMatchObject({ stage: "video-ready", problems: [] })
    const after = await latestScripts(pool, null, { dataRoot: root })
    expect(after.scripts[0].videoStatus).toBe("uploaded")
    expect(after.video).toMatchObject({
      width: 1080,
      height: 1920,
      problems: [],
    })
    // The upload sent the ticket back to Draft; nothing new was started.
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM campaign_runs WHERE ticket_id = $1",
          [ticketId],
        )
      ).rows[0].n,
    ).toBe(2)
  }, 120_000)

  it("researches again from details pasted after Scout stopped on an unreadable shop page", async () => {
    const lamp = FIXTURE_PRODUCTS.lamp
    // The pick's only page needs JavaScript (like Shopee's).
    const view = await saveTrendScan(root, [
      product(lamp.name, "https://js.example/lamp-l5"),
    ])
    const key = view.list!.picks.find((p) => p.candidate.name === lamp.name)!
      .candidate.key
    const on = { researchAvailable: true }
    await applyPickAction(db, root, {
      action: "approve",
      key,
      affiliateUrl: lamp.affiliateUrl,
    })
    const decision = (await loadDecisions(root))[key]
    if (decision?.status !== "approved") throw new Error("not approved")
    const worker = new Worker({
      pool,
      registry: createRegistry({
        verification: false,
        production: [
          createScoutHandler({
            config: readScoutConfig({
              DESKVERSE_SCOUT_RETRIEVAL: "on",
              DESKVERSE_SCOUT_HOST_INTERVAL_MS: "0",
            }),
            network: testNetwork({ port: sites.port }),
          }),
          createQuillHandler({ pool, config: readQuillConfig({}) }),
        ],
      }),
      leaseMs: 3_000,
      pollMs: 50,
      tickMs: 500,
      log: () => {},
      onTick: async () => {
        await advanceApprovedPicks(db, pool, root, on)
      },
    }).start()
    try {
      const stopped = await until(async () => {
        const p = (await advanceApprovedPicks(db, pool, root, on))[key]
        return p.stage === "research-stopped" ? p : null
      })
      if (stopped.stage === "research-stopped")
        expect(stopped.message).toMatch(/JavaScript/)
      // Nothing restarts by itself while the product is unchanged.
      await advanceApprovedPicks(db, pool, root, on)
      const count = async () =>
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM campaign_runs WHERE ticket_id = $1",
            [decision.ticketId],
          )
        ).rows[0].n
      expect(await count()).toBe(1)

      // The owner pastes the listing's details in the office.
      await applyPickAction(db, root, {
        action: "details",
        key,
        listingText:
          "Lumen Desk Lamp L5\nBrightness: 800 lumens\nColour temperature\t3000-6500K\nPower: 10 W",
      })
      const ready = await until(async () => {
        const p = (await advanceApprovedPicks(db, pool, root, on))[key]
        if (p.stage === "script-stopped") throw new Error(p.message)
        return p.stage === "script-ready" ? p : null
      })
      expect(ready.stage).toBe("script-ready")
      expect(await count()).toBe(3)
    } finally {
      await worker.stop()
    }
  }, 120_000)

  it("uses the details the trend scan read from the shop page at Approve", async () => {
    const view = await saveTrendScan(root, [
      product(
        "Lumen Desk Lamp L5 (scan)",
        "https://js.example/lamp-l5-scan",
        "Lumen Desk Lamp L5\nBrightness: 800 lumens\nColour temperature: 3000-6500K\nPower: 10 W",
      ),
    ])
    const key = view.list!.picks[0].candidate.key
    const on = { researchAvailable: true }
    // The owner only pastes the affiliate link.
    await applyPickAction(db, root, {
      action: "approve",
      key,
      affiliateUrl: "https://go.affiliate.example/track?id=l5scan",
    })
    const decision = (await loadDecisions(root))[key]
    if (decision?.status !== "approved") throw new Error("not approved")
    const notes = (
      await pool.query(
        "SELECT notes FROM ticket_products WHERE ticket_id = $1",
        [decision.ticketId],
      )
    ).rows[0].notes as string
    expect(notes).toMatch(/pasted from the shop listing ---\nLumen Desk Lamp/)
    const worker = new Worker({
      pool,
      registry: createRegistry({
        verification: false,
        production: [
          createScoutHandler({
            config: readScoutConfig({
              DESKVERSE_SCOUT_RETRIEVAL: "on",
              DESKVERSE_SCOUT_HOST_INTERVAL_MS: "0",
            }),
            network: testNetwork({ port: sites.port }),
          }),
          createQuillHandler({ pool, config: readQuillConfig({}) }),
        ],
      }),
      leaseMs: 3_000,
      pollMs: 50,
      tickMs: 500,
      log: () => {},
      onTick: async () => {
        await advanceApprovedPicks(db, pool, root, on)
      },
    }).start()
    try {
      const ready = await until(async () => {
        const p = (await advanceApprovedPicks(db, pool, root, on))[key]
        if (p.stage === "research-stopped" || p.stage === "script-stopped")
          throw new Error(p.message)
        return p.stage === "script-ready" ? p : null
      })
      expect(ready.stage).toBe("script-ready")
    } finally {
      await worker.stop()
    }
  }, 120_000)
})
