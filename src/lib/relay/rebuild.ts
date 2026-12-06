/**
 * Relay package rebuilding (DV-007B3): the decision rules, shared by the
 * "Rebuild package" button, `yarn relay:rebuild`'s dry run and the Relay
 * summary of `yarn db:backup:verify`, so all three always agree.
 *
 * Package files are derived data and aren't in backups. After a restore a
 * package can be rebuilt only if every pin still verifies AND the rebuilt
 * bytes equal the recorded package checksum. This module decides from facts
 * the caller gathered; it does no I/O.
 */
import type { PublicationStatus } from "@/lib/relay/types"

export type FilesState = "intact" | "missing" | "damaged"

export interface RebuildFacts {
  id: string
  status: PublicationStatus
  /** Whether the package folder matches its recorded checksum. */
  files: FilesState
  /** The `prepared` event recorded the manifest inputs (preparedAt…). */
  hasPreparationRecord: boolean
  /** Pins that no longer verify (empty when all do, or not yet checked). */
  pinProblems: string[]
}

export type RebuildVerdict =
  | { action: "rebuild" }
  | { action: "skip"; reason: "intact" | "needs_attention" }
  | { action: "unrecoverable"; problems: string[] }

export const NO_PREPARATION_RECORD =
  "This package was prepared before preparation times were recorded, so its manifest can't be reproduced byte for byte."

export function rebuildVerdict(f: RebuildFacts): RebuildVerdict {
  // A flagged package never becomes valid again; rebuilding can't change that.
  if (f.status === "needs_attention")
    return { action: "skip", reason: "needs_attention" }
  if (f.files === "intact") return { action: "skip", reason: "intact" }
  const problems = [
    ...(f.hasPreparationRecord ? [] : [NO_PREPARATION_RECORD]),
    ...f.pinProblems,
  ]
  return problems.length
    ? { action: "unrecoverable", problems }
    : { action: "rebuild" }
}

export interface RebuildPlan {
  entries: (RebuildFacts & { verdict: RebuildVerdict })[]
  counts: {
    total: number
    rebuild: number
    unrecoverable: number
    intact: number
    needsAttention: number
  }
}

/** The dry run: what `yarn relay:rebuild` would do, without doing any of it. */
export function planRebuild(facts: readonly RebuildFacts[]): RebuildPlan {
  const entries = facts.map((f) => ({ ...f, verdict: rebuildVerdict(f) }))
  const count = (pick: (e: (typeof entries)[number]) => boolean) =>
    entries.filter(pick).length
  return {
    entries,
    counts: {
      total: entries.length,
      rebuild: count((e) => e.verdict.action === "rebuild"),
      unrecoverable: count((e) => e.verdict.action === "unrecoverable"),
      intact: count(
        (e) => e.verdict.action === "skip" && e.verdict.reason === "intact",
      ),
      needsAttention: count(
        (e) =>
          e.verdict.action === "skip" && e.verdict.reason === "needs_attention",
      ),
    },
  }
}
