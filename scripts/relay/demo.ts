import { spawn, type ChildProcess } from "node:child_process"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"

import pg from "pg"

import { startFixtureSites, type FixtureSites } from "../scout/fixture-sites"
import { seedRelayFixtures } from "./fixtures"
import { parseDatabaseUrl } from "@/server/db/config"
import { readEnvFile } from "@/server/db/env-file"
import { journal } from "@/server/db/journal"
import { migrationsFolder, runMigrations } from "@/server/db/migrations"
import { createPool } from "@/server/db/pool"
import {
  assertTestDatabase,
  isScratchDatabaseName,
  scratchDatabaseName,
} from "@/server/db/test-guard"

/**
 * yarn relay:demo (DV-007B1): an isolated, loopback-only Relay demo.
 *
 * - Fails closed unless DATABASE_TEST_URL is a guarded test database that
 *   is neither the owner database nor the owner role (DATABASE_URL).
 * - Creates a fresh scratch database `deskverse_test_relaydemo_*` and a
 *   fresh temporary media folder, migrates the scratch database, and seeds
 *   three DEMO approved videos with Tempo schedules (one per platform).
 * - Starts the already built app (`yarn build` first) on 127.0.0.1:3220
 *   with only those as DATABASE_URL and DESKVERSE_DATA_DIR, and
 *   DESKVERSE_RELAY_DEMO=1. The owner's .env.local DATABASE_URL is never
 *   given to the app.
 * - Ctrl+C stops the app and removes the scratch database and folder.
 *
 * Nothing here contacts a social network; channels are simulated.
 *
 * RELAY_DEMO_AT_0009=1 (DV-007B3) starts the owner's situation instead: a
 * scratch database migrated only to 0009_tempo_scheduling (no Relay tables),
 * nothing seeded and Relay demo mode OFF, so /relay and /relay/history show
 * what the owner's normal server shows at 0009. Default port 3221.
 */

const AT_0009 = process.env.RELAY_DEMO_AT_0009 === "1"
const PORT = Number(process.env.RELAY_DEMO_PORT ?? (AT_0009 ? 3221 : 3220))
const fromFile = readEnvFile()
const test = parseDatabaseUrl(
  process.env.DATABASE_TEST_URL || fromFile.DATABASE_TEST_URL,
  "DATABASE_TEST_URL",
)
if (!test.ok) {
  console.error(`[relay demo] ${test.message} Refusing to start.`)
  process.exit(1)
}
const owner = parseDatabaseUrl(
  process.env.DATABASE_URL || fromFile.DATABASE_URL,
  "DATABASE_URL",
)
try {
  assertTestDatabase(test.config, owner.ok ? owner.config : null)
} catch (error) {
  console.error(`[relay demo] ${(error as Error).message}`)
  process.exit(1)
}
const base = test.config
const name = scratchDatabaseName("relaydemo")
let dataDir = ""
let child: ChildProcess | null = null
let sites: FixtureSites | null = null

const urlFor = (database: string) =>
  `postgresql://${encodeURIComponent(base.user)}:${encodeURIComponent(base.password)}@${base.host}:${base.port}/${database}`

async function admin<T>(work: (c: pg.Client) => Promise<T>) {
  const c = new pg.Client({ ...base, connectionTimeoutMillis: 5_000 })
  await c.connect()
  try {
    return await work(c)
  } finally {
    await c.end()
  }
}

let cleaning: Promise<void> | null = null

/** Idempotent: every caller waits for the same, complete cleanup. */
function cleanup(): Promise<void> {
  cleaning ??= (async () => {
    child?.kill("SIGTERM")
    await sites?.close().catch(() => {})
    if (isScratchDatabaseName(name))
      await admin((c) =>
        c.query(
          `DROP DATABASE IF EXISTS ${c.escapeIdentifier(name)} WITH (FORCE)`,
        ),
      ).catch(() =>
        console.error(`[relay demo] couldn't drop ${name}; drop it later.`),
      )
    if (dataDir) await fs.rm(dataDir, { recursive: true, force: true })
    console.log("[relay demo] stopped; scratch database and media removed.")
  })()
  return cleaning
}

async function main() {
  await admin((c) => c.query(`CREATE DATABASE ${c.escapeIdentifier(name)}`))
  dataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), `deskverse-relay-demo-${process.pid}-`),
  )
  const pool = createPool({ ...base, database: name }, { max: 6 })
  try {
    if (AT_0009) {
      // A copy of the migrations folder whose journal stops at 0009.
      const folder = path.join(dataDir, "migrations-0009")
      await fs.cp(migrationsFolder(), folder, { recursive: true })
      const last = journal.entries.findIndex(
        (e) => e.tag === "0009_tempo_scheduling",
      )
      const upTo = { ...journal, entries: journal.entries.slice(0, last + 1) }
      await fs.writeFile(
        path.join(folder, "meta", "_journal.json"),
        JSON.stringify(upTo),
      )
      await runMigrations(pool, upTo, folder)
      console.log("[relay demo] scratch database migrated to 0009 only.")
    } else {
      await runMigrations(pool, journal, migrationsFolder())
      sites = await startFixtureSites()
      console.log(
        "[relay demo] seeding three DEMO approved videos (renders take a minute)…",
      )
      const seeded = await seedRelayFixtures({
        pool,
        dataRoot: dataDir,
        fixturePort: sites.port,
      })
      console.log(`[relay demo] seeded ${seeded.length} scheduled DEMO videos.`)
    }
  } finally {
    await pool.end()
  }
  child = spawn(
    path.join(process.cwd(), "node_modules", ".bin", "next"),
    ["start", "-H", "127.0.0.1", "--port", String(PORT)],
    {
      stdio: "inherit",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: "production",
        DATABASE_URL: urlFor(name),
        DATABASE_TEST_URL: "",
        DESKVERSE_DATA_DIR: dataDir,
        ...(AT_0009 ? {} : { DESKVERSE_RELAY_DEMO: "1" }),
      },
    },
  )
  child.on("exit", () => void cleanup().then(() => process.exit(0)))
  console.log(
    `[relay demo] open http://127.0.0.1:${PORT}/relay (isolated demo; Ctrl+C to stop and clean up)`,
  )
}

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => void cleanup().then(() => process.exit(0)))

main().catch(async (error) => {
  console.error(`[relay demo] ${(error as Error).message}`)
  await cleanup()
  process.exit(1)
})
