import "server-only"

import os from "node:os"
import path from "node:path"

import { readDatabaseConfig, type DatabaseConfig } from "@/server/db/config"

type Env = Readonly<Record<string, string | undefined>>

/**
 * Relay demo mode (DV-007B1): the only mode in which Relay writes anything
 * (post texts, packages, simulated publishing). It fails closed unless all
 * of these hold:
 *
 * - DESKVERSE_RELAY_DEMO is exactly "1";
 * - the app's database is a guarded test database (`deskverse_test` or a
 *   scratch `deskverse_test_*`) used by a role whose name contains "test",
 *   never the owner database;
 * - DESKVERSE_DATA_DIR is an absolute path inside the system temp folder,
 *   never the owner's media folder.
 *
 * On the owner's normal server none of this is set, so Relay is read-only
 * there and creates no demo records.
 */
export interface RelayMode {
  demo: boolean
  /** Why demo mode is off (shown to the owner). */
  reason: string
}

export function relayMode(
  env: Env = process.env,
  database: DatabaseConfig | null = currentDatabase(env),
): RelayMode {
  if (env.DESKVERSE_RELAY_DEMO !== "1")
    return {
      demo: false,
      reason:
        "Relay demo mode is off. Packages and simulated publishing run only in the isolated demo (yarn relay:demo).",
    }
  if (
    !database ||
    !/^deskverse_test(_[a-z0-9_]{1,40})?$/.test(database.database) ||
    !database.user.includes("test")
  )
    return {
      demo: false,
      reason:
        "Relay demo mode refused: the database isn't a guarded test database.",
    }
  const dir = env.DESKVERSE_DATA_DIR?.trim()
  const tmp = path.resolve(os.tmpdir())
  if (
    !dir ||
    !path.isAbsolute(dir) ||
    !path.resolve(dir).startsWith(tmp + path.sep)
  )
    return {
      demo: false,
      reason:
        "Relay demo mode refused: DESKVERSE_DATA_DIR must be a temporary folder.",
    }
  return { demo: true, reason: "" }
}

function currentDatabase(env: Env): DatabaseConfig | null {
  const result = readDatabaseConfig(env)
  return result.ok ? result.config : null
}
