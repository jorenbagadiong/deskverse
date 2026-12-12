import { promises as fs } from "node:fs"
import path from "node:path"

import {
  parseCandidates,
  rankPicks,
  type PickList,
  type TrendCandidate,
} from "@/lib/scout/picks"
import { readPickSettings } from "@/server/scout/picks-config"

/**
 * The latest trend scan (Higgsfield workflow), kept as one private JSON
 * file in Deskverse's data folder: <data>/trend-scans/latest.json. Saving
 * replaces it atomically (write, then rename). Picks are ranked when read,
 * so the day's count (10 weekdays / 20 Saturdays) always matches today.
 */

export const MAX_SCAN_BYTES = 1024 * 1024

interface StoredScan {
  format: "trend-scan/1"
  savedAt: string
  candidates: TrendCandidate[]
}

export interface PicksView {
  scan: { savedAt: string; products: number } | null
  list: PickList | null
}

const file = (root: string) => path.join(root, "trend-scans", "latest.json")

export class ScanError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join(" "))
  }
}

export async function saveTrendScan(
  root: string,
  raw: unknown,
  now = new Date(),
): Promise<PicksView> {
  const parsed = parseCandidates(raw)
  if (!parsed.ok) throw new ScanError(parsed.problems)
  const target = file(root)
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
  const stored: StoredScan = {
    format: "trend-scan/1",
    savedAt: now.toISOString(),
    candidates: parsed.candidates,
  }
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(stored), { mode: 0o600 })
  await fs.rename(tmp, target)
  return view(stored, now)
}

function view(stored: StoredScan, now: Date): PicksView {
  return {
    scan: { savedAt: stored.savedAt, products: stored.candidates.length },
    list: rankPicks(stored.candidates, readPickSettings(), now),
  }
}

export async function loadPicks(
  root: string,
  now = new Date(),
): Promise<PicksView> {
  let text: string
  try {
    text = await fs.readFile(file(root), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { scan: null, list: null }
    throw error
  }
  const stored = JSON.parse(text) as StoredScan
  // Re-check what's on disk; a hand-edited file is reported, not trusted.
  const parsed = parseCandidates(stored.candidates)
  if (stored.format !== "trend-scan/1" || !parsed.ok)
    throw new ScanError([
      "The saved trend scan can't be read. Load the trend scan again.",
    ])
  return view({ ...stored, candidates: parsed.candidates }, now)
}
