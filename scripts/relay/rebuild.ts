import { describeDatabase, requireDatabase, run } from "../db/cli"

import { createPool } from "@/server/db/pool"
import { rebuildAll, rebuildDryRun } from "@/server/relay/store"
import { resolveDataRoot } from "@/server/video/storage"

/**
 * yarn relay:rebuild [--apply] (DV-007B3): rebuilds Relay package files
 * that are missing or damaged, typically after restoring a backup (package
 * files are derived data and aren't in backups).
 *
 * - **Dry run by default**: lists what would be rebuilt and what can't be,
 *   and changes nothing. It's read-only and works on any database (the
 *   owner's database at migration 0009 simply has no Relay tables).
 * - `--apply` rebuilds, and is subject to the same guard as every other
 *   Relay write: demo mode only (DESKVERSE_RELAY_DEMO=1, a guarded test
 *   database and a temporary DESKVERSE_DATA_DIR). Elsewhere it refuses.
 *
 * Byte-identical or nothing: every pin (Pixel MP4 SHA-256, Vera review
 * checksum, approval decision, post-text checksum, schedule revision) must
 * still verify, and the rebuilt manifest must reproduce the recorded
 * package checksum. A package that can't be rebuilt is logged, and an open
 * one is marked Needs Attention (reason package_unrecoverable). Exits 1 if
 * any rebuild failed.
 */
const apply = process.argv.includes("--apply")
const unknown = process.argv.slice(2).filter((a) => a !== "--apply")
if (unknown.length > 0)
  throw new Error(
    `Unknown option: ${unknown.join(" ")}. Usage: yarn relay:rebuild [--apply]`,
  )

const config = requireDatabase()
run(async () => {
  const pool = createPool(config, {
    max: 2,
    applicationName: "deskverse-relay-rebuild",
  })
  try {
    const dataRoot = resolveDataRoot()
    console.log(`Database: ${describeDatabase(config)}`)
    const dry = await rebuildDryRun(pool, dataRoot)
    if (!dry.installed) {
      console.log(
        "Publishing isn't set up on this database yet (no Relay tables).",
      )
      return
    }
    const { counts } = dry.plan
    console.log(
      `Packages: ${counts.total} · to rebuild: ${counts.rebuild} · can't be rebuilt: ${counts.unrecoverable} · intact: ${counts.intact} · needs attention (skipped): ${counts.needsAttention}`,
    )
    const label = (id: string) =>
      `${id.slice(0, 8)}  ${dry.products[id] ?? "video"}`
    if (!apply) {
      for (const e of dry.plan.entries) {
        if (e.verdict.action === "rebuild")
          console.log(`  would rebuild   ${label(e.id)}  [${e.status}]`)
        else if (e.verdict.action === "unrecoverable")
          console.log(
            `  can't rebuild   ${label(e.id)}  [${e.status}]\n                  ${e.verdict.problems.join("\n                  ")}`,
          )
      }
      console.log(
        counts.rebuild + counts.unrecoverable === 0
          ? "\nDry run: nothing to do."
          : "\nDry run: nothing was changed. Run `yarn relay:rebuild --apply` to rebuild.",
      )
      return
    }
    const reports = await rebuildAll(pool, dataRoot, { env: process.env })
    let failed = 0
    for (const r of reports) {
      if (r.result === "skipped") continue
      if (r.result === "failed") failed++
      console.log(
        `  ${r.result === "rebuilt" ? "rebuilt" : "FAILED "}   ${label(r.id)}  [${r.status}]  ${r.message}`,
      )
    }
    console.log(
      `\nDone: ${reports.filter((r) => r.result === "rebuilt").length} rebuilt, ${failed} failed.`,
    )
    if (failed > 0) process.exitCode = 1
  } finally {
    await pool.end()
  }
}, config.password)
