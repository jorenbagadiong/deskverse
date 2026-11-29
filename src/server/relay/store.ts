import { randomUUID } from "node:crypto"
import path from "node:path"

import type pg from "pg"

import { DEMO_CHANNELS, channelById } from "@/lib/relay/channels"
import {
  LINK_PLACEMENT,
  PLATFORM_NAME,
  TEMPLATE_DISCLOSURE,
  checkPostText,
  postTemplate,
} from "@/lib/relay/text"
import {
  MOCK_ACCOUNT_LABEL,
  SIMULATED_LABEL,
  checkDemoNotes,
  isRelayPlatform,
  type AttentionReason,
  type PostTextRecord,
  type PublicationEvent,
  type PublicationRecord,
  type RelayPlatform,
} from "@/lib/relay/types"
import { isUuid } from "@/lib/tickets/validation"
import { approvalEligibility } from "@/server/approvals/store"
import {
  canonicalJson,
  sha256,
  type Queryable,
} from "@/server/orchestrator/canonical"
import { transaction } from "@/server/orchestrator/store"
import { ticketRenderStorage } from "@/server/pixel/store"
import { PublishFailure, adapterFor } from "@/server/relay/adapter"
import { relayMode } from "@/server/relay/demo"
import {
  PackageError,
  buildPackage,
  discardPackage,
  packageFile,
  packagesRoot,
  verifyPackage,
} from "@/server/relay/package"
import { getSchedule, listSchedules, lockAndCheck } from "@/server/tempo/store"
import { HttpError, invalid, notFound } from "@/server/tickets/http"

/**
 * Relay store (DV-007B1, mock-first).
 *
 * Reads are always available (Tempo-only data when migration 0010 isn't
 * applied). Every write — post texts, packages, export, simulated
 * publishing — requires Relay demo mode (a guarded test database and a
 * temporary media folder; see demo.ts), so the owner's database never
 * receives demo records. Nothing here contacts a social network.
 *
 * Lock order matches Tempo: request advisory lock → ticket row (FOR
 * UPDATE) → pixel-deliverable and vera-review advisory locks (via
 * lockAndCheck) → schedule row → publication row.
 */

type Client = pg.PoolClient
type Env = Readonly<Record<string, string | undefined>>

export interface RelayOptions {
  now?: () => Date
  env?: Env
}

const conflict = (code: string, message: string): never => {
  throw new HttpError(409, code, message)
}

async function advisory(c: Client, key: string) {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key])
}

export async function relayInstalled(db: Queryable) {
  return (
    await db.query(
      "SELECT to_regclass('public.relay_publications') IS NOT NULL AS ok",
    )
  ).rows[0].ok as boolean
}

function requireWrite(env: Env | undefined) {
  const mode = relayMode(env)
  if (!mode.demo) throw new HttpError(403, "relay-demo-only", mode.reason)
}

async function requireInstalled(db: Queryable) {
  if (!(await relayInstalled(db)))
    throw new HttpError(
      503,
      "relay-not-installed",
      "Relay needs database migration 0010_relay_publications, which isn't applied here.",
    )
}

function fields(value: unknown, allowed: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalid([], "Send a JSON object.")
  const extra = Object.keys(value).filter((k) => !allowed.includes(k))
  if (extra.length) throw invalid([], `Unexpected fields: ${extra.join(", ")}.`)
  return value as Record<string, unknown>
}

function uuid(value: unknown, label: string) {
  if (!isUuid(value)) throw invalid([], `${label} must be a UUID.`)
  return value
}

function revisionOf(value: unknown, label: string) {
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw invalid([], `${label} must be a positive integer.`)
  return value as number
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v))

const PUBLICATION_SELECT = `SELECT p.*, t.number AS display_ticket_number, t.title AS display_ticket_title,
    snap.data->'product'->>'name' AS display_product_name
  FROM relay_publications p
  JOIN affiliate_tickets t ON t.id = p.ticket_id
  JOIN pixel_deliverables d ON d.id = p.deliverable_id
  JOIN pixel_render_jobs j ON j.id = d.render_job_id
  JOIN run_product_snapshots snap ON snap.id = j.snapshot_id`

function publicationOf(r: Record<string, unknown>): PublicationRecord {
  return {
    id: r.id as string,
    scheduleId: r.schedule_id as string,
    scheduleRevision: r.schedule_revision as number,
    ticketId: r.ticket_id as string,
    productId: r.product_id as string,
    deliverableId: r.deliverable_id as string,
    deliverableVersion: r.deliverable_version as number,
    deliverableSha256: r.deliverable_sha256 as string,
    reviewId: r.review_id as string,
    reviewVersion: r.review_version as number,
    reviewChecksum: r.review_checksum as string,
    decisionId: r.decision_id as string,
    platform: r.platform as RelayPlatform,
    scheduledAt: iso(r.scheduled_at),
    channelId: r.channel_id as string,
    channelMode: r.channel_mode as "mock",
    isDemo: r.is_demo as boolean,
    postTextId: r.post_text_id as string,
    postTextVersion: r.post_text_version as number,
    postTextChecksum: r.post_text_checksum as string,
    affiliateUrl: r.affiliate_url as string,
    packageSha256: r.package_sha256 as string,
    packageBytes: Number(r.package_bytes),
    status: r.status as PublicationRecord["status"],
    attentionReason: (r.attention_reason as AttentionReason) ?? null,
    simulationRef: (r.simulation_ref as string) ?? null,
    revision: r.revision as number,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    ...(r.display_ticket_number !== undefined
      ? {
          display: {
            productName: r.display_product_name as string,
            ticketNumber: r.display_ticket_number as number,
            ticketTitle: r.display_ticket_title as string,
          },
        }
      : {}),
  }
}

function eventOf(r: Record<string, unknown>): PublicationEvent {
  return {
    id: r.id as string,
    revision: r.revision as number,
    kind: r.kind as PublicationEvent["kind"],
    reason: (r.reason as AttentionReason) ?? null,
    simulationRef: (r.simulation_ref as string) ?? null,
    details: r.details as Record<string, unknown>,
    createdAt: iso(r.created_at),
  }
}

function postTextOf(r: Record<string, unknown>): PostTextRecord {
  return {
    id: r.id as string,
    deliverableId: r.deliverable_id as string,
    platform: r.platform as RelayPlatform,
    version: r.version as number,
    body: r.body as string,
    checksum: r.checksum as string,
    disclosure: r.disclosure as string,
    createdAt: iso(r.created_at),
  }
}

async function publicationRow(db: Queryable, id: string) {
  const row = (await db.query(`${PUBLICATION_SELECT} WHERE p.id = $1`, [id]))
    .rows[0]
  if (!row) throw notFound("That Relay package doesn't exist.")
  return row
}

async function history(db: Queryable, id: string) {
  return (
    await db.query(
      "SELECT * FROM relay_publication_events WHERE publication_id = $1 ORDER BY revision",
      [id],
    )
  ).rows.map(eventOf)
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Channels, mode, Ready to Prepare (from Tempo) and recent packages. */
export async function relayOverview(db: Queryable, options: RelayOptions = {}) {
  const mode = relayMode(options.env)
  const installed = await relayInstalled(db)
  const { items } = await listSchedules(
    db,
    { status: "scheduled" },
    { now: options.now },
  )
  const open = installed
    ? (
        await db.query(
          "SELECT schedule_id, id, status FROM relay_publications WHERE status IN ('prepared', 'exported', 'simulated')",
        )
      ).rows
    : []
  const openBySchedule = new Map(
    open
      .filter((r) => r.status !== "simulated")
      .map((r) => [r.schedule_id, r.id]),
  )
  // A schedule with a simulated outcome is complete: one simulation per schedule.
  const done = new Set(
    open.filter((r) => r.status === "simulated").map((r) => r.schedule_id),
  )
  const candidates = items
    .filter((s) => !done.has(s.id))
    .map((s) => ({
      schedule: s,
      channelId:
        DEMO_CHANNELS.find((c) => c.provider === s.platform)?.id ?? null,
      openPublicationId: openBySchedule.get(s.id) ?? null,
    }))
  const publications = installed
    ? (
        await db.query(
          `${PUBLICATION_SELECT} ORDER BY p.created_at DESC, p.id LIMIT 50`,
        )
      ).rows.map(publicationOf)
    : []
  const counts = { prepared: 0, exported: 0, simulated: 0, needs_attention: 0 }
  const activity: (PublicationEvent & {
    publicationId: string
    platform: RelayPlatform
    channelId: string
    productName: string
  })[] = []
  if (installed) {
    for (const r of (
      await db.query(
        "SELECT status, count(*)::int AS n FROM relay_publications GROUP BY status",
      )
    ).rows)
      counts[r.status as keyof typeof counts] = r.n
    for (const r of (
      await db.query(
        `SELECT e.*, p.platform, p.channel_id, snap.data->'product'->>'name' AS product_name
           FROM relay_publication_events e
           JOIN relay_publications p ON p.id = e.publication_id
           JOIN pixel_deliverables d ON d.id = p.deliverable_id
           JOIN pixel_render_jobs j ON j.id = d.render_job_id
           JOIN run_product_snapshots snap ON snap.id = j.snapshot_id
          ORDER BY e.created_at DESC, e.revision DESC LIMIT 20`,
      )
    ).rows)
      activity.push({
        ...eventOf(r),
        publicationId: r.publication_id,
        platform: r.platform,
        channelId: r.channel_id,
        productName: r.product_name,
      })
  }
  return {
    mode,
    installed,
    labels: { mock: MOCK_ACCOUNT_LABEL, simulated: SIMULATED_LABEL },
    channels: DEMO_CHANNELS,
    candidates,
    publications,
    counts,
    activity,
  }
}

/**
 * One schedule's Relay preparation view: live eligibility (never a saved
 * receipt), the frozen affiliate destination, the template and the latest
 * saved post text. Read-only.
 */
export async function relayCandidate(
  db: Queryable,
  scheduleId: string,
  dataRoot: string,
  options: RelayOptions = {},
) {
  uuid(scheduleId, "scheduleId")
  const schedule = await getSchedule(db, scheduleId, { now: options.now })
  const live = await approvalEligibility(db, schedule.deliverableId, dataRoot)
  const installed = await relayInstalled(db)
  const platform = isRelayPlatform(schedule.platform) ? schedule.platform : null
  const latest =
    installed && platform
      ? (
          await db.query(
            "SELECT * FROM relay_post_texts WHERE deliverable_id = $1 AND platform = $2 ORDER BY version DESC LIMIT 1",
            [schedule.deliverableId, platform],
          )
        ).rows[0]
      : undefined
  const blockers: string[] = []
  if (!platform)
    blockers.push("Relay has no channel for this platform ('other').")
  if (schedule.status !== "scheduled")
    blockers.push(`The schedule is ${schedule.status}.`)
  if (schedule.invalidationReason)
    blockers.push(
      "The schedule needs attention in Tempo: reconfirm or cancel it first.",
    )
  if (!live.eligibility.eligible)
    blockers.push(
      ...(live.eligibility.requiredOwnerActions.length
        ? live.eligibility.requiredOwnerActions
        : ["The video needs a current human approval."]),
    )
  else if (live.decision?.id !== schedule.decisionId)
    blockers.push(
      "The current approval isn't the one this schedule pins. Reconfirm the schedule in Tempo.",
    )
  const productName = live.candidate.snapshot.product.name
  return {
    schedule,
    eligible: blockers.length === 0,
    blockers,
    channel: platform
      ? (DEMO_CHANNELS.find((c) => c.provider === platform) ?? null)
      : null,
    productName,
    affiliateUrl: live.candidate.snapshot.product.affiliateUrl,
    placement: platform ? LINK_PLACEMENT[platform] : null,
    template: postTemplate(productName),
    templateDisclosure: TEMPLATE_DISCLOSURE,
    latestPostText: latest ? postTextOf(latest) : null,
  }
}

export async function publicationDetail(
  db: Queryable,
  id: string,
  dataRoot: string,
) {
  uuid(id, "publicationId")
  await requireInstalled(db)
  const raw = await publicationRow(db, id)
  const record = publicationOf(raw)
  const postText = postTextOf(
    (
      await db.query("SELECT * FROM relay_post_texts WHERE id = $1", [
        record.postTextId,
      ])
    ).rows[0],
  )
  const check = await verifyPackage(dataRoot, id, record.packageSha256)
  // Read-only readiness (B2): the same rule the locked gate applies, so the
  // confirmation dialog shows exactly what an export or simulation would
  // check. Nothing is recorded here.
  const s = (
    await db.query("SELECT * FROM tempo_schedules WHERE id = $1", [
      record.scheduleId,
    ])
  ).rows[0]
  const live = await approvalEligibility(db, record.deliverableId, dataRoot)
  const open = record.status === "prepared" || record.status === "exported"
  const wouldFlag = open ? attentionReasonFor(s, live, raw) : null
  const textOk = await postTextIntact(db, raw)
  const readiness = {
    approval: {
      eligible: live.eligibility.eligible,
      current: live.decision?.id === record.decisionId,
      kind: live.decision?.kind ?? null,
      requiredOwnerActions: live.eligibility.requiredOwnerActions,
    },
    schedule: {
      status: s.status as string,
      revision: s.revision as number,
      pinnedRevision: record.scheduleRevision,
      invalidationReason: (s.invalidation_reason as string) ?? null,
      scheduledAt: (s.scheduled_at as Date).toISOString(),
      ownerTimeZone: s.owner_time_zone as string,
    },
    postTextIntact: textOk,
    wouldFlag:
      wouldFlag ??
      (open && (!textOk || !check.ok) ? ("package_mismatch" as const) : null),
    valid: open && !wouldFlag && textOk && check.ok,
  }
  return {
    publication: record,
    readiness,
    postText,
    channel: channelById(record.channelId),
    placement: LINK_PLACEMENT[record.platform],
    integrity: check.ok
      ? { ok: true as const, problems: [] }
      : { ok: false as const, problems: check.problems },
    files: check.ok
      ? ((check.manifest.files as {
          name: string
          bytes: number
          sha256: string
        }[]) ?? [])
      : [],
    history: await history(db, id),
  }
}

// ---------------------------------------------------------------------------
// Writes (demo mode only)
// ---------------------------------------------------------------------------

export async function savePostText(
  pool: pg.Pool,
  value: unknown,
  dataRoot: string,
  options: RelayOptions = {},
) {
  requireWrite(options.env)
  await requireInstalled(pool)
  const b = fields(value, ["requestId", "deliverableId", "platform", "body"])
  const requestId = uuid(b.requestId, "requestId")
  const deliverableId = uuid(b.deliverableId, "deliverableId")
  if (typeof b.platform !== "string" || !isRelayPlatform(b.platform))
    throw invalid([], "Choose TikTok, YouTube Shorts or Instagram Reels.")
  const platform = b.platform
  return transaction(pool, async (c) => {
    await advisory(c, `relay-request:${requestId}`)
    const hash = sha256(canonicalJson({ op: "post-text", b }))
    const prior = (
      await c.query("SELECT * FROM relay_post_texts WHERE request_id = $1", [
        requestId,
      ])
    ).rows[0]
    if (prior) {
      if (prior.request_hash !== hash)
        conflict("request-reused", "This request ID was already used.")
      return { postText: postTextOf(prior), replayed: true }
    }
    const live = await approvalEligibility(c, deliverableId, dataRoot)
    if (live.candidate.snapshot.ticket.platform !== platform)
      conflict(
        "wrong-platform",
        `This video was produced for ${live.candidate.snapshot.ticket.platform}, not ${PLATFORM_NAME[platform]}.`,
      )
    const checked = checkPostText(
      b.body,
      platform,
      live.candidate.snapshot.product.affiliateUrl,
    )
    if (!checked.ok)
      throw invalid(
        checked.problems.map((message) => ({ path: "body", message })),
        checked.problems[0],
      )
    await advisory(c, `relay-post-text:${deliverableId}:${platform}`)
    const version =
      1 +
      (
        await c.query(
          "SELECT coalesce(max(version), 0)::int AS v FROM relay_post_texts WHERE deliverable_id = $1 AND platform = $2",
          [deliverableId, platform],
        )
      ).rows[0].v
    const row = (
      await c.query(
        `INSERT INTO relay_post_texts (deliverable_id, platform, version, body, checksum, disclosure, request_id, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [
          deliverableId,
          platform,
          version,
          checked.text,
          sha256(checked.text),
          checked.disclosure,
          requestId,
          hash,
        ],
      )
    ).rows[0]
    return { postText: postTextOf(row), replayed: false }
  })
}

async function replayPublication(c: Client, requestId: string, hash: string) {
  const prior = (
    await c.query(
      "SELECT * FROM relay_publication_events WHERE request_id = $1",
      [requestId],
    )
  ).rows[0]
  if (!prior) return null
  if (prior.request_hash !== hash)
    conflict(
      "request-reused",
      "This request ID was already used for a different Relay request.",
    )
  return {
    publication: publicationOf(await publicationRow(c, prior.publication_id)),
    event: eventOf(prior),
    replayed: true,
  }
}

async function lockSchedule(c: Client, id: string) {
  const row = (
    await c.query("SELECT * FROM tempo_schedules WHERE id = $1 FOR UPDATE", [
      id,
    ])
  ).rows[0]
  if (!row) throw notFound("That schedule doesn't exist.")
  return row
}

async function deliverableFile(
  c: Client,
  deliverableId: string,
  dataRoot: string,
) {
  const d = (
    await c.query(
      "SELECT pixel_job_id, byte_size, sha256, deliverable_version FROM pixel_deliverables WHERE id = $1",
      [deliverableId],
    )
  ).rows[0]
  const file = await ticketRenderStorage(dataRoot)
    .resolveCompletedOutput(d.pixel_job_id)
    .catch(() => null)
  return { d, file }
}

/**
 * Prepares a verified export package for one schedule. Early preparation
 * (before the scheduled time) is allowed: it is never publication
 * permission. Requires an active, valid schedule at the expected revision,
 * the live current approval it pins, a saved post-text version for this
 * video and platform, and the matching demo channel.
 */
export async function preparePublication(
  pool: pg.Pool,
  value: unknown,
  dataRoot: string,
  options: RelayOptions = {},
) {
  requireWrite(options.env)
  await requireInstalled(pool)
  const b = fields(value, [
    "requestId",
    "scheduleId",
    "expectedScheduleRevision",
    "postTextId",
    "channelId",
  ])
  const requestId = uuid(b.requestId, "requestId")
  const scheduleId = uuid(b.scheduleId, "scheduleId")
  const expected = revisionOf(
    b.expectedScheduleRevision,
    "expectedScheduleRevision",
  )
  const postTextId = uuid(b.postTextId, "postTextId")
  if (typeof b.channelId !== "string") throw invalid([], "Choose a channel.")
  const channel = channelById(b.channelId)
  if (!channel) throw invalid([], "Unknown channel.")
  const now = (options.now ?? (() => new Date()))()
  let built: string | null = null
  try {
    return await transaction(pool, async (c) => {
      await advisory(c, `relay-request:${requestId}`)
      const hash = sha256(canonicalJson({ op: "prepare", b }))
      const replay = await replayPublication(c, requestId, hash)
      if (replay) return replay
      const first = (
        await c.query(
          "SELECT deliverable_id FROM tempo_schedules WHERE id = $1",
          [scheduleId],
        )
      ).rows[0]
      if (!first) throw notFound("That schedule doesn't exist.")
      const live = await lockAndCheck(c, first.deliverable_id, dataRoot)
      const s = await lockSchedule(c, scheduleId)
      if (s.status !== "scheduled")
        conflict("schedule-closed", `This schedule is ${s.status}.`)
      if (s.invalidated_at)
        conflict(
          "schedule-needs-attention",
          "This schedule needs attention in Tempo: reconfirm or cancel it first.",
        )
      if (s.revision !== expected)
        conflict(
          "stale-schedule",
          "The schedule changed since this page loaded. Reload it first.",
        )
      if (!live.eligibility.eligible || !live.decision || !live.review)
        conflict(
          "not-eligible",
          `This video isn't eligible: ${live.eligibility.requiredOwnerActions.join(" ") || "it needs a current human approval."}`,
        )
      if (
        live.decision!.id !== s.decision_id ||
        live.review!.id !== s.review_id
      )
        conflict(
          "approval-changed",
          "The current approval isn't the one this schedule pins. Reconfirm the schedule in Tempo.",
        )
      if (channel.provider !== s.platform || channel.connectionMode !== "mock")
        conflict(
          "wrong-channel",
          "This channel doesn't match the schedule's platform.",
        )
      const text = (
        await c.query("SELECT * FROM relay_post_texts WHERE id = $1", [
          postTextId,
        ])
      ).rows[0]
      if (
        !text ||
        text.deliverable_id !== s.deliverable_id ||
        text.platform !== s.platform
      )
        conflict(
          "wrong-post-text",
          "Save the post text for this exact video and platform first.",
        )
      const open = (
        await c.query(
          "SELECT id FROM relay_publications WHERE schedule_id = $1 AND status IN ('prepared', 'exported')",
          [scheduleId],
        )
      ).rows[0]
      if (open)
        conflict(
          "already-prepared",
          "This schedule already has an open package.",
        )
      const completed = (
        await c.query(
          "SELECT id FROM relay_publications WHERE schedule_id = $1 AND status = 'simulated'",
          [scheduleId],
        )
      ).rows[0]
      if (completed)
        conflict(
          "already-simulated",
          "This schedule already has a simulated outcome; a schedule is simulated only once.",
        )
      const { d, file } = await deliverableFile(c, s.deliverable_id, dataRoot)
      if (!file) conflict("media-missing", "The approved MP4 is missing.")
      const affiliateUrl = live.candidate.snapshot.product.affiliateUrl
      const id = randomUUID()
      const manifest = {
        format: "deskverse-relay-package",
        formatVersion: 1,
        demo: true,
        notice: `DEMO package for a simulated channel (${MOCK_ACCOUNT_LABEL}). Preparing or downloading it is not publishing.`,
        publicationId: id,
        preparedAt: now.toISOString(),
        channel: {
          id: channel.id,
          provider: channel.provider,
          displayName: channel.displayName,
          connectionMode: channel.connectionMode,
        },
        platform: s.platform,
        schedule: {
          id: s.id,
          revision: s.revision,
          scheduledAt: (s.scheduled_at as Date).toISOString(),
          ownerTimeZone: s.owner_time_zone,
          quotaDate: (s.quota_date instanceof Date
            ? s.quota_date.toISOString()
            : String(s.quota_date)
          ).slice(0, 10),
        },
        ticket: {
          id: s.ticket_id,
          number: live.candidate.ticketNumber,
          title: live.candidate.snapshot.ticket.title,
        },
        product: {
          id: s.product_id,
          name: live.candidate.snapshot.product.name,
        },
        deliverable: {
          id: s.deliverable_id,
          version: s.deliverable_version,
          sha256: s.deliverable_sha256,
          bytes: Number(d.byte_size),
        },
        review: {
          id: s.review_id,
          version: s.review_version,
          checksum: s.review_checksum,
        },
        decision: { id: s.decision_id },
        postText: {
          id: text.id,
          version: text.version,
          checksum: text.checksum,
          disclosure: text.disclosure,
        },
        affiliate: {
          url: affiliateUrl,
          placement: LINK_PLACEMENT[s.platform as RelayPlatform].text,
          placementVerified:
            LINK_PLACEMENT[s.platform as RelayPlatform].verified,
        },
        videoDisclosure:
          "The video shows Pixel's affiliate disclosure on every scene.",
      }
      const pkg = await buildPackage(dataRoot, {
        publicationId: id,
        manifest,
        mp4Path: file!.path,
        mp4Sha256: s.deliverable_sha256,
        mp4Bytes: Number(d.byte_size),
        postText: text.body,
      }).catch((error) => {
        if (error instanceof PackageError && error.code === "media_mismatch")
          conflict("media-mismatch", error.message)
        throw error
      })
      built = id
      await c.query(
        `INSERT INTO relay_publications (id, schedule_id, schedule_revision, ticket_id, product_id, deliverable_id, deliverable_version,
           deliverable_sha256, review_id, review_version, review_checksum, decision_id, platform, scheduled_at, channel_id, channel_mode,
           is_demo, post_text_id, post_text_version, post_text_checksum, affiliate_url, package_sha256, package_bytes, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'mock', true, $16, $17, $18, $19, $20, $21, 'prepared')`,
        [
          id,
          s.id,
          s.revision,
          s.ticket_id,
          s.product_id,
          s.deliverable_id,
          s.deliverable_version,
          s.deliverable_sha256,
          s.review_id,
          s.review_version,
          s.review_checksum,
          s.decision_id,
          s.platform,
          s.scheduled_at,
          channel.id,
          text.id,
          text.version,
          text.checksum,
          affiliateUrl,
          pkg.manifestSha256,
          pkg.bytes,
        ],
      )
      const ev = (
        await c.query(
          `INSERT INTO relay_publication_events (publication_id, revision, kind, details, request_id, request_hash)
           VALUES ($1, 1, 'prepared', $2, $3, $4) RETURNING *`,
          [
            id,
            {
              early: (s.scheduled_at as Date).getTime() > now.getTime(),
              manifestSha256: pkg.manifestSha256,
            },
            requestId,
            hash,
          ],
        )
      ).rows[0]
      return {
        publication: publicationOf(await publicationRow(c, id)),
        event: eventOf(ev),
        replayed: false,
      }
    })
  } catch (error) {
    // The package folder exists only while its record does.
    if (built) await discardPackage(dataRoot, built).catch(() => {})
    throw error
  }
}

type Gate =
  | { ok: true; pub: Record<string, unknown> }
  | { ok: false; pub: Record<string, unknown>; reason: AttentionReason }

/**
 * Re-checks one open package under locks: schedule unchanged and valid,
 * the pinned approval still current and eligible, the MP4 intact and the
 * package files matching their manifest.
 */
async function gate(
  c: Client,
  id: string,
  dataRoot: string,
  expectedRevision: number | null,
): Promise<Gate> {
  const first = (
    await c.query(
      "SELECT deliverable_id, schedule_id FROM relay_publications WHERE id = $1",
      [id],
    )
  ).rows[0]
  if (!first) throw notFound("That Relay package doesn't exist.")
  const live = await lockAndCheck(c, first.deliverable_id, dataRoot)
  const s = await lockSchedule(c, first.schedule_id)
  const pub = (
    await c.query("SELECT * FROM relay_publications WHERE id = $1 FOR UPDATE", [
      id,
    ])
  ).rows[0]
  if (expectedRevision !== null && pub.revision !== expectedRevision)
    conflict(
      "stale-package",
      "This package changed since this page loaded. Reload it first.",
    )
  if (pub.status === "needs_attention")
    conflict(
      "package-needs-attention",
      "This package needs attention and can't be exported or simulated. Prepare a new one after fixing the cause.",
    )
  if (pub.status === "simulated")
    conflict("already-simulated", "This package was already simulated.")
  const reason = attentionReasonFor(s, live, pub)
  if (reason) return { ok: false, pub, reason }
  if (!(await postTextIntact(c, pub)))
    return { ok: false, pub, reason: "package_mismatch" }
  const check = await verifyPackage(dataRoot, id, pub.package_sha256)
  if (!check.ok) return { ok: false, pub, reason: "package_mismatch" }
  return { ok: true, pub }
}

type Live = Awaited<ReturnType<typeof approvalEligibility>>

/**
 * The one rule that decides whether an open package is still valid,
 * shared by the locked gate (writes) and the read-only readiness summary.
 */
function attentionReasonFor(
  s: Record<string, unknown>,
  live: Live,
  pub: Record<string, unknown>,
): AttentionReason | null {
  if (s.status === "cancelled") return "schedule_cancelled"
  if (s.status === "superseded") return "schedule_superseded"
  if (s.invalidated_at) return "schedule_invalidated"
  if (s.revision !== pub.schedule_revision) return "schedule_changed"
  if (live.eligibility.reasons.includes("media_integrity"))
    return "media_mismatch"
  if (!live.eligibility.eligible) return "not_eligible"
  if (live.decision?.id !== pub.decision_id) return "approval_changed"
  return null
}

/** The pinned post-text version still matches and still passes validation. */
async function postTextIntact(db: Queryable, pub: Record<string, unknown>) {
  const text = (
    await db.query(
      "SELECT body, checksum FROM relay_post_texts WHERE id = $1",
      [pub.post_text_id],
    )
  ).rows[0]
  return (
    !!text &&
    text.checksum === pub.post_text_checksum &&
    sha256(text.body) === text.checksum &&
    checkPostText(
      text.body,
      pub.platform as RelayPlatform,
      pub.affiliate_url as string,
    ).ok
  )
}

async function markAttention(
  c: Client,
  pub: Record<string, unknown>,
  reason: AttentionReason,
) {
  const revision = (pub.revision as number) + 1
  await c.query(
    "UPDATE relay_publications SET status = 'needs_attention', attention_reason = $2, revision = $3 WHERE id = $1",
    [pub.id, reason, revision],
  )
  await c.query(
    `INSERT INTO relay_publication_events (publication_id, revision, kind, reason, details)
     VALUES ($1, $2, 'needs_attention', $3, $4)`,
    [pub.id, revision, reason, { source: "relay-check" }],
  )
}

function attentionError(reason: AttentionReason): never {
  throw new HttpError(
    409,
    "package-needs-attention",
    `This package now needs attention and was blocked: ${reasonText(reason)}`,
  )
}

const reasonText = (reason: AttentionReason) =>
  ({
    schedule_changed: "the schedule changed after preparation.",
    schedule_invalidated: "the schedule was invalidated.",
    schedule_cancelled: "the schedule was cancelled.",
    schedule_superseded: "a newer video replaced the schedule.",
    approval_changed: "the current approval isn't the pinned one.",
    not_eligible: "the video is no longer eligible.",
    media_mismatch: "the approved MP4 is missing or changed.",
    package_mismatch: "a package file is missing or changed.",
  })[reason]

/** Shared body of export and simulate: check, then transition. */
async function act(
  pool: pg.Pool,
  value: unknown,
  dataRoot: string,
  op: "export" | "simulate",
) {
  const b = fields(
    value,
    op === "export"
      ? ["requestId", "publicationId", "expectedRevision"]
      : [
          "requestId",
          "publicationId",
          "expectedRevision",
          "confirmed",
          "notes",
          "demoFailure",
        ],
  )
  const requestId = uuid(b.requestId, "requestId")
  const id = uuid(b.publicationId, "publicationId")
  const expected = revisionOf(b.expectedRevision, "expectedRevision")
  let notes = ""
  if (op === "simulate") {
    // The owner explicitly confirms the simulated posting step (B2).
    if (b.confirmed !== true)
      throw invalid(
        [{ path: "confirmed", message: "Confirm the simulated posting step." }],
        "Confirm that you completed the simulated posting step before recording it.",
      )
    const n = checkDemoNotes(b.notes)
    if (!n.ok) throw invalid([{ path: "notes", message: n.problem }], n.problem)
    notes = n.notes
    if (b.demoFailure !== undefined && typeof b.demoFailure !== "boolean")
      throw invalid([], "demoFailure must be true or false.")
  }
  const outcome = await transaction(pool, async (c) => {
    await advisory(c, `relay-request:${requestId}`)
    const hash = sha256(canonicalJson({ op, b }))
    const replay = await replayPublication(c, requestId, hash)
    if (replay) return { ok: true as const, result: replay }
    const g = await gate(c, id, dataRoot, expected)
    if (!g.ok) {
      await markAttention(c, g.pub, g.reason)
      return { ok: false as const, reason: g.reason }
    }
    const pub = g.pub
    const revision = (pub.revision as number) + 1
    if (op === "export") {
      await c.query(
        "UPDATE relay_publications SET status = 'exported', revision = $2 WHERE id = $1",
        [id, revision],
      )
      const ev = (
        await c.query(
          `INSERT INTO relay_publication_events (publication_id, revision, kind, details, request_id, request_hash)
           VALUES ($1, $2, 'exported', $3, $4, $5) RETURNING *`,
          [
            id,
            revision,
            { files: 4, note: "Downloaded or opened locally. Not published." },
            requestId,
            hash,
          ],
        )
      ).rows[0]
      return {
        ok: true as const,
        result: {
          publication: publicationOf(await publicationRow(c, id)),
          event: eventOf(ev),
          replayed: false,
        },
      }
    }
    if (pub.status !== "exported")
      conflict(
        "export-first",
        "Export the package before simulating publication.",
      )
    const channel = channelById(pub.channel_id as string)
    if (!channel || pub.channel_mode !== "mock" || !pub.is_demo)
      conflict(
        "not-mock",
        "Only a demo package on a mock channel can be simulated.",
      )
    const dir = path.join(packagesRoot(dataRoot), id)
    const result = await adapterFor(channel!).publish(
      {
        publicationId: id,
        platform: pub.platform as RelayPlatform,
        channel: channel!,
        manifestSha256: pub.package_sha256 as string,
        files: {
          video: path.join(dir, "video.mp4"),
          postText: path.join(dir, "post.txt"),
          manifest: path.join(dir, "manifest.json"),
        },
      },
      { demoFailure: b.demoFailure === true },
    )
    await c.query(
      "UPDATE relay_publications SET status = 'simulated', simulation_ref = $2, revision = $3 WHERE id = $1",
      [id, result.reference, revision],
    )
    const ev = (
      await c.query(
        `INSERT INTO relay_publication_events (publication_id, revision, kind, simulation_ref, details, request_id, request_hash)
         VALUES ($1, $2, 'simulated', $3, $4, $5, $6) RETURNING *`,
        [
          id,
          revision,
          result.reference,
          {
            label: SIMULATED_LABEL,
            adapter: "mock",
            confirmedBy: "owner",
            evidence: "synthetic demo evidence; not proof of a post",
            ...(notes ? { notes } : {}),
          },
          requestId,
          hash,
        ],
      )
    ).rows[0]
    return {
      ok: true as const,
      result: {
        publication: publicationOf(await publicationRow(c, id)),
        event: eventOf(ev),
        replayed: false,
      },
    }
  })
  // A failed check is committed first (it is permanent), then reported.
  if (!outcome.ok) attentionError(outcome.reason)
  return outcome.result
}

/**
 * act(), with a failed publish step reported as a safe-to-retry error:
 * the transaction rolled back, so nothing was recorded and the package is
 * still exported.
 */
async function actReportingFailure(
  pool: pg.Pool,
  value: unknown,
  dataRoot: string,
  op: "export" | "simulate",
) {
  try {
    return await act(pool, value, dataRoot, op)
  } catch (error) {
    if (error instanceof PublishFailure)
      throw new HttpError(
        502,
        "simulation-failed",
        `${error.message} The package is still exported; you can retry.`,
      )
    throw error
  }
}

/** Records an export (files downloaded or opened locally). Never publication. */
export async function exportPublication(
  pool: pg.Pool,
  value: unknown,
  dataRoot: string,
  options: RelayOptions = {},
) {
  requireWrite(options.env)
  await requireInstalled(pool)
  return act(pool, value, dataRoot, "export")
}

/**
 * Records an owner-confirmed simulated posting step through the mock
 * adapter: "SIMULATED — NOT ACTUALLY PUBLISHED". The simulated event is the
 * single completion record. Demo only.
 */
export async function simulatePublication(
  pool: pg.Pool,
  value: unknown,
  dataRoot: string,
  options: RelayOptions = {},
) {
  requireWrite(options.env)
  await requireInstalled(pool)
  return actReportingFailure(pool, value, dataRoot, "simulate")
}

/**
 * Explicit integrity check. A failed check is recorded permanently (the
 * package can never become valid again, even if the input is reverted).
 */
export async function checkPublication(
  pool: pg.Pool,
  id: string,
  dataRoot: string,
  options: RelayOptions = {},
) {
  requireWrite(options.env)
  await requireInstalled(pool)
  uuid(id, "publicationId")
  const outcome = await transaction(pool, async (c) => {
    const pub = (
      await c.query("SELECT status FROM relay_publications WHERE id = $1", [id])
    ).rows[0]
    if (!pub) throw notFound("That Relay package doesn't exist.")
    if (pub.status === "needs_attention" || pub.status === "simulated")
      return { ok: true as const }
    const g = await gate(c, id, dataRoot, null)
    if (!g.ok) {
      await markAttention(c, g.pub, g.reason)
      return { ok: false as const, reason: g.reason }
    }
    return { ok: true as const }
  })
  return {
    ok: outcome.ok,
    reason: outcome.ok ? null : outcome.reason,
    publication: publicationOf(await publicationRow(pool, id)),
  }
}

/**
 * A package file for download or preview. Refused once the package needs
 * attention, and every file is re-verified against its manifest first.
 */
export async function packageDownload(
  db: Queryable,
  id: string,
  name: string,
  dataRoot: string,
) {
  uuid(id, "publicationId")
  await requireInstalled(db)
  const pub = publicationOf(await publicationRow(db, id))
  if (pub.status === "needs_attention")
    throw new HttpError(
      409,
      "package-needs-attention",
      "This package needs attention; its files can't be downloaded.",
    )
  const check = await verifyPackage(dataRoot, id, pub.packageSha256)
  if (!check.ok)
    throw new HttpError(
      409,
      "package-mismatch",
      "A package file is missing or changed. Run Check to record it.",
    )
  return packageFile(dataRoot, id, name)
}
