import { parseArgs } from "node:util"

import { describeDatabase, fail, requireDatabase, run } from "./cli"

import { readDatabaseConfig } from "@/server/db/config"
import { assertTestDatabase } from "@/server/db/test-guard"

import { createPool } from "@/server/db/pool"
import { journal } from "@/server/db/journal"
import {
  migrationsFolder,
  migrationStatus,
  runMigrations,
} from "@/server/db/migrations"

/**
 * yarn db:migrate — applies pending versioned migrations (drizzle/) to the
 * development database in DATABASE_URL. Safe to repeat.
 *
 * yarn db:migrate --test-database does the same to the shared test
 * database in DATABASE_TEST_URL instead (never DATABASE_URL). It refuses
 * unless the test-database guard passes: the database is `deskverse_test`
 * (or a scratch `deskverse_test_*`), the role contains "test", and neither
 * matches the development database or role.
 */
const { values } = parseArgs({
  options: { "test-database": { type: "boolean" } },
})
const config = values["test-database"] ? testDatabase() : requireDatabase()

function testDatabase() {
  const test = requireDatabase("DATABASE_TEST_URL")
  const development = readDatabaseConfig()
  try {
    assertTestDatabase(test, development.ok ? development.config : null)
  } catch (error) {
    fail((error as Error).message)
  }
  return test
}
run(async () => {
  const pool = createPool(config, {
    max: 1,
    applicationName: "deskverse-migrate",
  })
  try {
    console.log(`Migrating ${describeDatabase(config)}…`)
    const applied = await runMigrations(pool, journal, migrationsFolder())
    const status = await migrationStatus(pool, journal)
    console.log(
      applied.length === 0
        ? `✓ Already up to date (${status.current ?? "no migrations"}).`
        : `✓ Applied ${applied.length}: ${applied.join(", ")}. Current: ${status.current}.`,
    )
  } finally {
    await pool.end()
  }
}, config.password)
