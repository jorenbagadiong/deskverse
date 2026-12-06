/**
 * Relay's line in `yarn db:backup:verify` (DV-007B3): how many packages a
 * backup holds, and how many of them could be rebuilt after a restore.
 * Pure parsing and counting (tests/relay-rebuild.test.ts); the backup code
 * feeds it rows read from the dump with pg_restore.
 *
 * "Rebuildable" here means everything a backup can show: the package
 * isn't flagged Needs Attention, its `prepared` event recorded the manifest
 * inputs, and its approved MP4 is in the backup. Each rebuild still
 * re-verifies every pin (and the rebuilt bytes) after the restore.
 */
import { manifestRecordOf } from "@/lib/relay/manifest"

export type CopyRow = Record<string, string | null>

/** Undoes COPY's text-format escapes in one field. */
function unescapeCopy(value: string): string | null {
  if (value === "\\N") return null
  return value.replace(/\\(.)/g, (_, ch: string) =>
    ch === "n" ? "\n" : ch === "t" ? "\t" : ch === "r" ? "\r" : ch,
  )
}

/** Rows of one table from `pg_restore --data-only` output (COPY blocks). */
export function parseCopy(text: string, table: string): CopyRow[] {
  const header = new RegExp(
    `^COPY public\\.${table} \\(([^)]*)\\) FROM stdin;$`,
    "m",
  ).exec(text)
  if (!header) return []
  const columns = header[1].split(",").map((c) => c.trim().replace(/"/g, ""))
  const rows: CopyRow[] = []
  const body = text.slice(header.index + header[0].length + 1)
  for (const line of body.split("\n")) {
    if (line === "\\.") break
    const cells = line.split("\t")
    rows.push(
      Object.fromEntries(
        columns.map((c, i) => [c, unescapeCopy(cells[i] ?? "\\N")]),
      ),
    )
  }
  return rows
}

export interface RelayBackupSummary {
  /** The backup's schema has Relay's tables (migration 0010 or later). */
  present: boolean
  packages: number
  rebuildable: number
  notRebuildable: number
  /** Rows in relay_publication_log (null before migration 0011). */
  logEntries: number | null
  /** Why each non-rebuildable package can't be (counted by reason). */
  reasons: Record<string, number>
}

export function summarizeRelayBackup(input: {
  publications: CopyRow[]
  events: CopyRow[]
  /** SHA-256 of every Pixel MP4 in the backup. */
  videoSha256: ReadonlySet<string>
  logEntries: number | null
}): RelayBackupSummary {
  const recorded = new Set<string>()
  for (const e of input.events) {
    if (e.kind !== "prepared" || e.revision !== "1" || !e.publication_id)
      continue
    let details: unknown = null
    try {
      details = e.details ? JSON.parse(e.details) : null
    } catch {
      details = null
    }
    if (manifestRecordOf(details)) recorded.add(e.publication_id)
  }
  const reasons: Record<string, number> = {}
  const no = (why: string) => (reasons[why] = (reasons[why] ?? 0) + 1)
  let rebuildable = 0
  for (const p of input.publications) {
    if (p.status === "needs_attention") no("needs attention")
    else if (!p.id || !recorded.has(p.id)) no("no preparation record")
    else if (
      !p.deliverable_sha256 ||
      !input.videoSha256.has(p.deliverable_sha256)
    )
      no("video not in the backup")
    else rebuildable++
  }
  return {
    present: true,
    packages: input.publications.length,
    rebuildable,
    notRebuildable: input.publications.length - rebuildable,
    logEntries: input.logEntries,
    reasons,
  }
}
