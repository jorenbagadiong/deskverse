import path from "node:path"

import { fail, run } from "./cli"

import { relayBackupSummary, verifyBackup } from "@/server/backup/backup"

/**
 * yarn db:backup:verify <backup folder> — re-checks every checksum, then
 * reports what the backup holds for Relay (packages, and how many could be
 * rebuilt after a restore). Read-only.
 */
const dir = process.argv[2]
if (!dir) fail("Usage: yarn db:backup:verify <backup folder>")
run(async () => {
  const problems = await verifyBackup(path.resolve(dir))
  if (problems.length > 0)
    fail(`Backup is damaged:\n  - ${problems.join("\n  - ")}`)
  console.log(
    "✓ Backup is intact: every checksum matches and the dump is readable.",
  )
  const relay = await relayBackupSummary(path.resolve(dir))
  if (!relay.present) {
    console.log(
      "Relay: not in this backup (the schema predates migration 0010).",
    )
    return
  }
  const why = Object.entries(relay.reasons)
    .map(([reason, n]) => `${n} ${reason}`)
    .join(", ")
  console.log(
    `Relay: ${relay.packages} package${relay.packages === 1 ? "" : "s"} · ${relay.rebuildable} rebuildable · ${relay.notRebuildable} not rebuildable${why ? ` (${why})` : ""}${relay.logEntries === null ? "" : ` · ${relay.logEntries} log entr${relay.logEntries === 1 ? "y" : "ies"}`}`,
  )
  if (relay.packages > 0)
    console.log(
      "       Package files aren't in backups; after a restore run `yarn relay:rebuild` (dry run first).",
    )
})
