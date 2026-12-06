import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"

import type pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createScratchDatabase, type ScratchDatabase } from "./helpers"
import {
  createBackup,
  restoreBackup,
  verifyBackup,
} from "@/server/backup/backup"
import { journal } from "@/server/db/journal"
import {
  migrationRelation,
  migrationsFolder,
  runMigrations,
  type Journal,
} from "@/server/db/migrations"
import { createPool } from "@/server/db/pool"

/**
 * Backups when the database is behind the code (DV-007B3): the applied
 * migrations are an exact prefix of the journal (a database at 0009 with
 * code at 0011). Backups only read, so they work; the manifest records the
 * database's own level and a restore lands at that level. A database that
 * is ahead of the code, or whose history diverges, is still refused.
 * Scratch databases and a temporary data folder only.
 */

const AT = "0009_tempo_scheduling"
let temp = ""
let root = ""
const dbs: ScratchDatabase[] = []

function upTo(tag: string): Journal {
  const i = journal.entries.findIndex((e) => e.tag === tag)
  expect(i).toBeGreaterThan(0)
  return { ...journal, entries: journal.entries.slice(0, i + 1) }
}

async function folderFor(label: string, j: Journal) {
  const folder = path.join(temp, `migrations-${label}`)
  await fs.cp(migrationsFolder(), folder, { recursive: true })
  await fs.writeFile(
    path.join(folder, "meta", "_journal.json"),
    JSON.stringify(j),
  )
  return folder
}

async function scratch(label: string, j: Journal) {
  const db = await createScratchDatabase(label)
  dbs.push(db)
  const pool = createPool(db.config, { max: 2 })
  await runMigrations(pool, j, await folderFor(label, j))
  return { db, pool }
}

async function counts(pool: pg.Pool) {
  const out: Record<string, number> = {}
  const names = (
    await pool.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1",
    )
  ).rows.map((r) => r.tablename as string)
  for (const n of names)
    out[n] = (
      await pool.query(`SELECT count(*)::int AS n FROM "${n}"`)
    ).rows[0].n
  return out
}

/** What a refused backup left behind: nothing (the folder may not even exist). */
const written = (name: string) =>
  fs.readdir(path.join(temp, name)).catch(() => [] as string[])

const backupOf = (db: ScratchDatabase, code: Journal, label: string) =>
  createBackup({
    db: db.config,
    journal: code,
    dataRoot: root,
    backupsRoot: path.join(temp, `backups-${label}`),
    projectRoot: process.cwd(),
    deskverseVersion: "DV-007B3 test",
    checkProcesses: false,
  })

beforeAll(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "deskverse-backup-behind-"))
  root = path.join(temp, "data")
  await fs.mkdir(root)
}, 120_000)

afterAll(async () => {
  for (const db of dbs) {
    for (let attempt = 1; ; attempt++) {
      try {
        await db.drop()
        break
      } catch (error) {
        if (!/terminate process/.test(String(error)) || attempt === 10)
          throw error
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
  }
  if (temp) await fs.rm(temp, { recursive: true, force: true })
})

describe("backups when the database is behind the code", () => {
  it("backs up a database at 0009 with code at 0011, records its own level, and restores to it", async () => {
    const { db, pool } = await scratch("bk09", upTo(AT))
    try {
      // The classifier agrees: behind, not refused.
      expect(await migrationRelation(pool, journal)).toBe("behind")
      const before = await counts(pool)
      await pool.end()
      const { dir, manifest } = await backupOf(db, journal, "behind")
      expect(manifest.database.migrations.current).toBe(AT)
      expect(manifest.database.migrations.applied).toBe(10)
      // Relay's tables don't exist at 0009, so the manifest has none.
      expect(Object.keys(manifest.database.tables)).not.toContain(
        "relay_publications",
      )
      expect(await verifyBackup(dir)).toEqual([])

      // Restore to a database at that level still works (and stays at 0009).
      const target = await createScratchDatabase("bk09r")
      dbs.push(target)
      const restored = await restoreBackup({
        dir,
        target: target.config,
        dataRoot: path.join(temp, "restored-09"),
        journal,
      })
      expect(restored.migration).toBe(AT)
      const rp = createPool(target.config, { max: 2 })
      try {
        expect(await counts(rp)).toEqual(before)
        expect(await migrationRelation(rp, journal)).toBe("behind")
        // …and then migrating forward is the normal path.
        expect(await runMigrations(rp, journal, migrationsFolder())).toEqual([
          "0010_relay_publications",
          "0011_relay_history_recovery",
        ])
        expect(await migrationRelation(rp, journal)).toBe("equal")
        const after = await counts(rp)
        for (const [t, n] of Object.entries(before)) expect(after[t], t).toBe(n)
      } finally {
        await rp.end()
      }
    } finally {
      await pool.end().catch(() => {})
    }
  }, 300_000)

  it("still backs up a database that matches the code exactly", async () => {
    const { db, pool } = await scratch("bkeq", journal)
    await pool.end()
    const { dir, manifest } = await backupOf(db, journal, "equal")
    expect(manifest.database.migrations.current).toBe(
      journal.entries.at(-1)!.tag,
    )
    expect(await verifyBackup(dir)).toEqual([])
  }, 300_000)

  it("refuses a database that is ahead of the code, and writes nothing", async () => {
    const { db, pool } = await scratch("bkah", journal)
    await pool.end()
    // Code that only knows 0009, against a database already at 0011.
    await expect(backupOf(db, upTo(AT), "ahead")).rejects.toThrow(
      /migrations this code doesn't know about/,
    )
    expect(await written("backups-ahead")).toEqual([])
  }, 300_000)

  it("refuses a database whose history diverges, and writes nothing", async () => {
    const { db, pool } = await scratch("bkdv", journal)
    try {
      // A gap: 0005 was never applied but later migrations were.
      const gap = journal.entries[5].when
      await pool.query(
        'DELETE FROM drizzle."__drizzle_migrations" WHERE created_at = $1',
        [gap],
      )
      expect(await migrationRelation(pool, journal)).toBe("diverged")
    } finally {
      await pool.end()
    }
    await expect(backupOf(db, journal, "diverged")).rejects.toThrow(
      /history doesn't match/,
    )
    expect(await written("backups-diverged")).toEqual([])
  }, 300_000)

  it("refuses a database with no migrations applied", async () => {
    const db = await createScratchDatabase("bkem")
    dbs.push(db)
    await expect(backupOf(db, journal, "empty")).rejects.toThrow(
      /nothing to back up/,
    )
  }, 120_000)
})
