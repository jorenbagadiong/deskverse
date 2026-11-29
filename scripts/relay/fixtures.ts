import { randomUUID } from "node:crypto"

import type pg from "pg"

import { planVera, seedVideos, settle, worker } from "../vera/fixtures"
import { CHECKLIST, type Checklist } from "@/lib/approvals/policy"
import { RELAY_PLATFORMS, type RelayPlatform } from "@/lib/relay/types"
import { localDateOf } from "@/lib/tempo/time"
import { approvalEligibility, recordDecision } from "@/server/approvals/store"
import {
  createSchedule,
  getTempoSettings,
  saveTempoSettings,
} from "@/server/tempo/store"
import { createVeraHandler } from "@/server/vera/handler"

/**
 * Relay demo and test fixtures (DV-007B1), for disposable test databases
 * only: one real approved video per Relay platform (Pixel MP4, Vera review,
 * an explicit approval recorded in the scratch database), Tempo
 * preferences, and one active schedule each, two days ahead. These are
 * DEMO records; they never touch the owner database.
 */

const DAY = 86_400_000
export const DEMO_ZONE = "Asia/Manila"
const checklist = Object.fromEntries(
  Object.keys(CHECKLIST).map((k) => [k, true]),
) as Checklist

export interface RelayFixture {
  platform: RelayPlatform
  ticketId: string
  productId: string
  deliverableId: string
  scheduleId: string
}

export async function approveForDemo(
  pool: pg.Pool,
  dataRoot: string,
  deliverableId: string,
) {
  const live = await approvalEligibility(pool, deliverableId, dataRoot)
  return (
    await recordDecision(
      pool,
      deliverableId,
      {
        requestId: randomUUID(),
        expectedDecisionId: live.decision?.id ?? null,
        reviewId: live.review!.id,
        kind: "approved",
        notes: "DEMO fixture approval (isolated test database).",
        reason: "",
        checklist,
        revision: null,
      },
      dataRoot,
    )
  ).decision
}

export async function reviewForDemo(
  pool: pg.Pool,
  dataRoot: string,
  ticketId: string,
  items: { productId: string; deliverableId: string }[],
) {
  const run = await planVera(pool, dataRoot, ticketId, items)
  const w = worker(pool, [
    createVeraHandler({
      pool,
      dataRoot,
      commands: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    }),
  ])
  try {
    const status = await settle(pool, run.runId)
    if (status !== "completed") throw new Error(`Vera run ${status}`)
  } finally {
    await w.stop()
  }
}

export async function seedRelayFixtures(options: {
  pool: pg.Pool
  dataRoot: string
  fixturePort: number
  platforms?: readonly RelayPlatform[]
  now?: number
}): Promise<RelayFixture[]> {
  const { pool, dataRoot } = options
  const now = options.now ?? Date.now()
  const made: Omit<RelayFixture, "scheduleId">[] = []
  for (const platform of options.platforms ?? RELAY_PLATFORMS) {
    const seed = await seedVideos({
      pool,
      dataRoot,
      fixturePort: options.fixturePort,
      count: 1,
      platform,
    })
    const d = seed.deliverables[0]
    await reviewForDemo(pool, dataRoot, seed.ticketId, [
      { productId: d.product_id, deliverableId: d.id },
    ])
    await approveForDemo(pool, dataRoot, d.id)
    made.push({
      platform,
      ticketId: seed.ticketId,
      productId: d.product_id,
      deliverableId: d.id,
    })
  }
  const current = await getTempoSettings(pool)
  if (!current)
    await saveTempoSettings(
      pool,
      { ownerTimeZone: DEMO_ZONE, dailyLimit: 10 },
      null,
      { now: () => new Date(now) },
    )
  const localDate = localDateOf(now + 2 * DAY, DEMO_ZONE)
  const out: RelayFixture[] = []
  for (const [i, m] of made.entries()) {
    const live = await approvalEligibility(pool, m.deliverableId, dataRoot)
    const { schedule } = await createSchedule(
      pool,
      {
        requestId: randomUUID(),
        ticketId: m.ticketId,
        productId: m.productId,
        deliverableId: m.deliverableId,
        expectedDecisionId: live.decision!.id,
        platform: m.platform,
        priority: "normal",
        localDate,
        localTime: `${String(10 + i).padStart(2, "0")}:00`,
        timeZone: DEMO_ZONE,
      },
      dataRoot,
      { now: () => new Date(now) },
    )
    out.push({ ...m, scheduleId: schedule.id })
  }
  return out
}
