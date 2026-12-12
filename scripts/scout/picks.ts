import "../load-env"

import { readFileSync } from "node:fs"

import {
  NICHE_ANGLE_LABEL,
  PICK_SOURCE_LABEL,
  parseCandidates,
  rankPicks,
  type Pick,
} from "@/lib/scout/picks"
import { readPickSettings } from "@/server/scout/picks-config"
import { saveTrendScan } from "@/server/scout/picks-store"
import { resolveDataRoot } from "@/server/video/storage"

/**
 * yarn scout:picks <trend-scan.json> [--date YYYY-MM-DD] [--save]
 *
 * Ranks the products from a trend scan into today's picks (10 on
 * weekdays, 20 on Saturdays by default) and prints them for the owner to
 * approve. Reads one local file and fetches nothing. With --save, it also
 * becomes the latest scan that the office shows (Scout → Top picks).
 * See docs/higgsfield-workflow.md for the file format.
 */
const args = process.argv.slice(2)
const file = args.find(
  (a, i) => !a.startsWith("--") && args[i - 1] !== "--date",
)
const dateArg = args[args.indexOf("--date") + 1]
if (!file) {
  console.error(
    "Usage: yarn scout:picks <trend-scan.json> [--date YYYY-MM-DD] [--save]",
  )
  process.exit(2)
}

let raw: unknown
try {
  raw = JSON.parse(readFileSync(file, "utf8"))
} catch (error) {
  console.error(`Couldn't read ${file}: ${(error as Error).message}`)
  process.exit(2)
}
const parsed = parseCandidates(raw)
if (!parsed.ok) {
  console.error("The trend scan has problems:")
  for (const p of parsed.problems) console.error(`  - ${p}`)
  process.exit(1)
}

// Noon in Manila on the given date, so the weekday never slips.
const now =
  args.includes("--date") && /^\d{4}-\d{2}-\d{2}$/.test(dateArg ?? "")
    ? new Date(`${dateArg}T12:00:00+08:00`)
    : new Date()
const list = rankPicks(parsed.candidates, readPickSettings(), now)

const line = (p: Pick) => {
  const c = p.candidate
  const angle = c.angle ? NICHE_ANGLE_LABEL[c.angle] : "OUTSIDE TREND"
  return [
    `${String(p.rank).padStart(2)}. ${c.name} — PHP ${c.pricePhp} · ${PICK_SOURCE_LABEL[c.source]} · ${angle} · score ${p.score}`,
    `    ${p.why.join(" · ")}`,
    c.url ? `    ${c.url}` : null,
  ]
    .filter(Boolean)
    .join("\n")
}

function print() {
  console.log(
    `Picks for ${list.weekday} ${list.date}: ${list.picks.length} of ${list.count} (${list.nicheSlots} niche, ${list.trendSlots} outside trends)\n`,
  )
  for (const p of list.picks) console.log(line(p))
  for (const w of list.warnings) console.log(`\nNote: ${w}`)
  if (list.reserve.length) {
    console.log(`\nReserve (eligible, not picked today):`)
    for (const p of list.reserve.slice(0, 10)) console.log(line(p))
  }
  if (list.rejected.length) {
    console.log(`\nNot eligible:`)
    for (const r of list.rejected)
      console.log(`  - ${r.candidate.name}: ${r.reasons.join(" ")}`)
  }
}

;(args.includes("--save")
  ? saveTrendScan(resolveDataRoot(), raw).then(() =>
      console.log(
        "Saved as the latest trend scan (Scout → Top picks in the office).\n",
      ),
    )
  : Promise.resolve()
)
  .then(print)
  .catch((error: unknown) => {
    console.error(
      `Couldn't save the trend scan: ${error instanceof Error ? error.message : String(error)}`,
    )
    process.exit(1)
  })
