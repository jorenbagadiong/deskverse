import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ScanError, loadPicks, saveTrendScan } from "@/server/scout/picks-store"

let root: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "dv-picks-"))
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

const SATURDAY = new Date("2026-12-12T04:00:00Z")
const product = (name: string, angle: string | null = "kitchen_hacks") => ({
  name,
  source: "tiktok_shop",
  pricePhp: 299,
  angle,
  affiliate: { available: true, commissionXtra: false, ratePercent: 10 },
  signals: { sold: 1000 },
})

describe("saved trend scan", () => {
  it("is empty until a scan is saved", async () => {
    expect(await loadPicks(root, SATURDAY)).toEqual({ scan: null, list: null })
  })

  it("saves a scan privately and ranks today's picks when read", async () => {
    const saved = await saveTrendScan(
      root,
      [product("A"), product("B", null)],
      SATURDAY,
    )
    expect(saved.scan).toEqual({
      savedAt: SATURDAY.toISOString(),
      products: 2,
    })
    const loaded = await loadPicks(root, SATURDAY)
    expect(loaded.list?.count).toBe(20)
    expect(loaded.list?.picks.map((p) => p.candidate.name)).toEqual(["A", "B"])
    const stat = await fs.stat(path.join(root, "trend-scans", "latest.json"))
    expect(stat.mode & 0o777).toBe(0o600)
    expect(
      (await fs.readdir(path.join(root, "trend-scans"))).filter((f) =>
        f.endsWith(".tmp"),
      ),
    ).toEqual([])
  })

  it("refuses a bad scan and keeps the last good one", async () => {
    await saveTrendScan(root, [product("A")], SATURDAY)
    await expect(
      saveTrendScan(root, [{ name: "x" }], SATURDAY),
    ).rejects.toBeInstanceOf(ScanError)
    expect((await loadPicks(root, SATURDAY)).scan?.products).toBe(1)
  })

  it("reports a damaged file instead of trusting it", async () => {
    await saveTrendScan(root, [product("A")], SATURDAY)
    await fs.writeFile(
      path.join(root, "trend-scans", "latest.json"),
      JSON.stringify({ format: "trend-scan/1", candidates: [{ bad: true }] }),
    )
    await expect(loadPicks(root, SATURDAY)).rejects.toBeInstanceOf(ScanError)
  })
})
