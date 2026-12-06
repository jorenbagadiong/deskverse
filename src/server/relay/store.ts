import { randomUUID } from "node:crypto"
import path from "node:path"

import type pg from "pg"

import { DEMO_CHANNELS, channelById } from "@/lib/relay/channels"
import {
  HISTORY_PAGE_SIZE,
  eventItem,
  logItem,
  mergeTimeline,
  type HistoryFilters,
  type TimelineItem,
} from "@/lib/relay/history"
import {
  buildManifest,
  manifestRecordOf,
  type ManifestRecord,
} from "@/lib/relay/manifest"
import {
  NO_PREPARATION_RECORD,
  planRebuild,
  rebuildVerdict,
  type FilesState,
  type RebuildFacts,
} from "@/lib/relay/rebuild"
import {
  LINK_PLACEMENT,
  PLATFORM_NAME,
  TEMPLATE_DISCLOSURE,
  checkPostText,
  postTemplate,
} from "@/lib/relay/text"
import {
  MOCK_ACCOUNT_LABEL,
  RETRACTED_LABEL,
  RETRACTED_SIMULATED_LABEL,
  SIMULATED_LABEL,
  checkDemoNotes,
  checkRetractionReason,
  isRelayPlatform,
  retractionRefusal,
  type AttentionReason,
  type PostTextRecord,
  type PublicationEvent,
  type PublicationLogEntry,
  type PublicationLogKind,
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
  packageState,
  packagesRoot,
  rebuildPackage,
  stateOfCheck,
  verifyPackage,
} from "@/server/relay/package"
import { fileDigest } from "@/server/vera/video"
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

/**
 * Migration 0011 (the log table, `retracted`, rebuilds). A database that
 * is at 0010 still works read-only and can still prepare, export and
 * simulate; it just has no log, retractions or rebuilds.
 */
export async function relayLogInstalled(db: Queryable) {
  return (
    await db.query(
      "SELECT to_regclass('public.relay_publication_log') IS NOT NULL AS ok",
    )
  ).rows[0].ok as boolean
}

async function requireLog(db: Queryable) {
  if (!(await relayLogInstalled(db)))
    throw new HttpError(
      503,
      "relay-needs-0011",
      "This needs database migration 0011_relay_history_recovery, which isn't applied here.",
    )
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
    reason: (r.reason as string) ?? null,
    simulationRef: (r.simulation_ref as string) ?? null,
    details: r.details as Record<string, unknown>,
    requestId: (r.request_id as string) ?? null,
    createdAt: iso(r.created_at),
  }
}

function logOf(r: Record<string, unknown>): PublicationLogEntry {
  return {
    id: r.id as string,
    kind: r.kind as PublicationLogKind,
    code: r.code as string,
    message: r.message as string,
    details: r.details as Record<string, unknown>,
    requestId: (r.request_id as string) ?? null,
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

/** Log entries (failed attempts, rebuilds); none before migration 0011. */
async function logEntries(db: Queryable, id: string) {
  if (!(await relayLogInstalled(db))) return []
  return (
    await db.query(
      "SELECT * FROM relay_publication_log WHERE publication_id = $1 ORDER BY created_at, id",
      [id],
    )
  ).rows.map(logOf)
}

/** One timeline: status events and log entries together, newest first. */
async function timeline(db: Queryable, id: string): Promise<TimelineItem[]> {
  return mergeTimeline(await history(db, id), await logEntries(db, id))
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
  const counts = {
    prepared: 0,
    exported: 0,
    simulated: 0,
    needs_attention: 0,
    retracted: 0,
  }
  const logInstalled = installed && (await relayLogInstalled(db))
  const activity: (TimelineItem & {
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
    // Recent activity: status events and (from 0011) failed attempts and
    // rebuilds, newest first.
    const context = `p.platform, p.channel_id, snap.data->'product'->>'name' AS product_name
           FROM %T% x
           JOIN relay_publications p ON p.id = x.publication_id
           JOIN pixel_deliverables d ON d.id = p.deliverable_id
           JOIN pixel_render_jobs j ON j.id = d.render_job_id
           JOIN run_product_snapshots snap ON snap.id = j.snapshot_id
          ORDER BY x.created_at DESC LIMIT 20`
    const recent = (
      await db.query(
        `SELECT x.*, ${context.replace("%T%", "relay_publication_events")}`,
      )
    ).rows.map((r) => ({
      item: eventItem(eventOf(r)),
      r,
    }))
    if (logInstalled)
      recent.push(
        ...(
          await db.query(
            `SELECT x.*, ${context.replace("%T%", "relay_publication_log")}`,
          )
        ).rows.map((r) => ({ item: logItem(logOf(r)), r })),
      )
    recent.sort(
      (a, b) =>
        Date.parse(b.item.at) - Date.parse(a.item.at) ||
        (b.item.key < a.item.key ? 1 : -1),
    )
    for (const { item, r } of recent.slice(0, 20))
      activity.push({
        ...item,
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
  const files = stateOfCheck(check).state
  // Rebuilding (DV-007B3): offered whenever the files aren't intact and the
  // package isn't flagged. The prediction (from the same rules and pin
  // checks the rebuild itself runs) tells the owner what will happen.
  const rebuildFacts = await packageFacts(db, raw, dataRoot, files)
  const rebuildAllowed =
    files !== "intact" && record.status !== "needs_attention"
  const verdict = rebuildVerdict(rebuildFacts)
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
    filesState: files,
    rebuild: {
      /** The "Rebuild package" button is offered (demo mode only writes). */
      available: rebuildAllowed,
      /** What an attempt would do right now. */
      outcome:
        verdict.action === "rebuild"
          ? ("rebuild" as const)
          : verdict.action === "unrecoverable"
            ? ("unrecoverable" as const)
            : ("none" as const),
      problems: verdict.action === "unrecoverable" ? verdict.problems : [],
    },
    retraction: { refusal: retractionRefusal(record.status) },
    history: await history(db, id),
    timeline: await timeline(db, id),
  }
}

// ---------------------------------------------------------------------------
// Rebuilding after a restore (DV-007B3)
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>

/** The manifest inputs recorded when the package was prepared, if any. */
async function preparationRecord(
  db: Queryable,
  id: string,
): Promise<ManifestRecord | null> {
  const r = (
    await db.query(
      "SELECT details FROM relay_publication_events WHERE publication_id = $1 AND kind = 'prepared' AND revision = 1",
      [id],
    )
  ).rows[0]
  return r ? manifestRecordOf(r.details) : null
}

/**
 * Pins that no longer verify: the Pixel MP4 (version, SHA-256 and the file's
 * actual bytes), the Vera review, the approval decision, the post-text
 * checksum and the schedule revision. Read-only; the rebuild itself runs it
 * under the same locks as the other writes.
 */
async function rebuildPinProblems(
  db: Queryable,
  pub: Row,
  dataRoot: string,
): Promise<string[]> {
  const problems: string[] = []
  const { d, file } = await deliverableFile(
    db,
    pub.deliverable_id as string,
    dataRoot,
  )
  if (
    !d ||
    d.sha256 !== pub.deliverable_sha256 ||
    d.deliverable_version !== pub.deliverable_version
  )
    problems.push(
      "The approved video no longer matches this package (version or checksum).",
    )
  else if (!file) problems.push("The approved MP4 is missing.")
  else if ((await fileDigest(file.path)) !== pub.deliverable_sha256)
    problems.push("The approved MP4's contents no longer match its SHA-256.")
  const review = (
    await db.query(
      "SELECT review_version, checksum FROM vera_reviews WHERE id = $1",
      [pub.review_id],
    )
  ).rows[0]
  if (
    !review ||
    review.checksum !== pub.review_checksum ||
    review.review_version !== pub.review_version
  )
    problems.push("The Vera review this package pins no longer verifies.")
  const decision = (
    await db.query(
      "SELECT deliverable_sha256, review_id FROM approval_decisions WHERE id = $1",
      [pub.decision_id],
    )
  ).rows[0]
  if (
    !decision ||
    decision.deliverable_sha256 !== pub.deliverable_sha256 ||
    decision.review_id !== pub.review_id
  )
    problems.push("The approval decision this package pins no longer verifies.")
  const text = (
    await db.query(
      "SELECT version, body, checksum FROM relay_post_texts WHERE id = $1",
      [pub.post_text_id],
    )
  ).rows[0]
  if (
    !text ||
    sha256(text.body) !== text.checksum ||
    text.checksum !== pub.post_text_checksum ||
    text.version !== pub.post_text_version
  )
    problems.push("The post text this package pins no longer verifies.")
  const s = (
    await db.query("SELECT * FROM tempo_schedules WHERE id = $1", [
      pub.schedule_id,
    ])
  ).rows[0]
  const open = pub.status === "prepared" || pub.status === "exported"
  if (!s) problems.push("The schedule this package pins no longer exists.")
  else if (open) {
    if (
      s.status !== "scheduled" ||
      s.invalidated_at ||
      s.revision !== pub.schedule_revision
    )
      problems.push("The schedule changed since this package was prepared.")
  } else {
    const recorded = (
      await db.query(
        "SELECT 1 FROM tempo_schedule_events WHERE schedule_id = $1 AND revision = $2",
        [pub.schedule_id, pub.schedule_revision],
      )
    ).rows[0]
    if (!recorded || s.revision < (pub.schedule_revision as number))
      problems.push("The schedule revision this package pins isn't recorded.")
  }
  return problems
}

/** The facts the rebuild rules decide from (pin checks only when needed). */
async function packageFacts(
  db: Queryable,
  pub: Row,
  dataRoot: string,
  files: FilesState,
): Promise<RebuildFacts> {
  const record = await preparationRecord(db, pub.id as string)
  const needsPins = files !== "intact" && pub.status !== "needs_attention"
  return {
    id: pub.id as string,
    status: pub.status as RebuildFacts["status"],
    files,
    hasPreparationRecord: record !== null,
    pinProblems: needsPins ? await rebuildPinProblems(db, pub, dataRoot) : [],
  }
}

/**
 * What a rebuild of every package would do, without doing any of it: the
 * dry run behind `yarn relay:rebuild`. Read-only.
 */
export async function rebuildDryRun(db: Queryable, dataRoot: string) {
  if (!(await relayInstalled(db)))
    return {
      installed: false as const,
      plan: planRebuild([]),
      products: {} as Record<string, string>,
    }
  const rows = (
    await db.query(`${PUBLICATION_SELECT} ORDER BY p.created_at, p.id`)
  ).rows
  const facts: RebuildFacts[] = []
  const products: Record<string, string> = {}
  for (const row of rows) {
    const state = await packageState(
      dataRoot,
      row.id as string,
      row.package_sha256 as string,
    )
    facts.push(await packageFacts(db, row, dataRoot, state.state))
    products[row.id as string] = row.display_product_name as string
  }
  return { installed: true as const, plan: planRebuild(facts), products }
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

/**
 * A request ID answered by the log (a failed simulation or a rebuild):
 * the same request replays what was logged; the same ID with a different
 * payload is refused. Request IDs share one namespace across events and
 * the log.
 */
async function replayLogged(
  c: Client,
  requestId: string,
  hash: string,
): Promise<PublicationLogEntry | null> {
  if (!(await relayLogInstalled(c))) return null
  const prior = (
    await c.query("SELECT * FROM relay_publication_log WHERE request_id = $1", [
      requestId,
    ])
  ).rows[0]
  if (!prior) return null
  if (prior.request_hash !== hash)
    conflict(
      "request-reused",
      "This request ID was already used for a different Relay request.",
    )
  return logOf(prior)
}

async function replayPublication(c: Client, requestId: string, hash: string) {
  const prior = (
    await c.query(
      "SELECT * FROM relay_publication_events WHERE request_id = $1",
      [requestId],
    )
  ).rows[0]
  if (!prior) {
    // A log entry with this ID means it was used for another operation.
    if (await replayLogged(c, requestId, hash))
      conflict(
        "request-reused",
        "This request ID was already used for a different Relay request.",
      )
    return null
  }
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

/**
 * The same locks as every other Relay write, in the same order (request
 * lock → ticket row → Pixel and Vera advisory locks → schedule row →
 * publication row), without re-running the live eligibility checks: for
 * writes that need only the package itself (retract, rebuild).
 */
async function lockPackage(c: Client, id: string) {
  const first = (
    await c.query(
      "SELECT deliverable_id, schedule_id FROM relay_publications WHERE id = $1",
      [id],
    )
  ).rows[0]
  if (!first) throw notFound("That Relay package doesn't exist.")
  const d = (
    await c.query(
      "SELECT ticket_id, product_id FROM pixel_deliverables WHERE id = $1",
      [first.deliverable_id],
    )
  ).rows[0]
  await c.query("SELECT id FROM affiliate_tickets WHERE id = $1 FOR UPDATE", [
    d.ticket_id,
  ])
  await advisory(c, `pixel-deliverable:${d.product_id}`)
  await advisory(c, `vera-review:${first.deliverable_id}`)
  const schedule = await lockSchedule(c, first.schedule_id)
  const pub = (
    await c.query("SELECT * FROM relay_publications WHERE id = $1 FOR UPDATE", [
      id,
    ])
  ).rows[0]
  return { schedule, pub: pub as Row }
}

async function deliverableFile(
  c: Queryable,
  deliverableId: string,
  dataRoot: string,
) {
  const d = (
    await c.query(
      "SELECT pixel_job_id, byte_size, sha256, deliverable_version FROM pixel_deliverables WHERE id = $1",
      [deliverableId],
    )
  ).rows[0]
  const file = d
    ? await ticketRenderStorage(dataRoot)
        .resolveCompletedOutput(d.pixel_job_id)
        .catch(() => null)
    : null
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
      const quotaDate = (
        s.quota_date instanceof Date
          ? s.quota_date.toISOString()
          : String(s.quota_date)
      ).slice(0, 10)
      const preparedAt = now.toISOString()
      // Pure function of its inputs: a rebuild after a restore calls it
      // again with the same recorded inputs and must get the same bytes.
      const manifest = buildManifest({
        publicationId: id,
        preparedAt,
        channel: {
          id: channel.id,
          provider: channel.provider,
          displayName: channel.displayName,
          connectionMode: channel.connectionMode,
        },
        platform: s.platform as RelayPlatform,
        schedule: {
          id: s.id,
          revision: s.revision,
          scheduledAt: (s.scheduled_at as Date).toISOString(),
          ownerTimeZone: s.owner_time_zone,
          quotaDate,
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
        decisionId: s.decision_id,
        postText: {
          id: text.id,
          version: text.version,
          checksum: text.checksum,
          disclosure: text.disclosure,
        },
        affiliateUrl,
      })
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
              // What a rebuild needs that isn't pinned elsewhere (0011+).
              manifestInputs: {
                preparedAt,
                ownerTimeZone: s.owner_time_zone as string,
                quotaDate,
              },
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
  if (pub.status === "retracted")
    conflict(
      "package-retracted",
      "This package was retracted; it can't be exported or simulated.",
    )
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
  source = "relay-check",
) {
  const revision = (pub.revision as number) + 1
  await c.query(
    "UPDATE relay_publications SET status = 'needs_attention', attention_reason = $2, revision = $3 WHERE id = $1",
    [pub.id, reason, revision],
  )
  await c.query(
    `INSERT INTO relay_publication_events (publication_id, revision, kind, reason, details)
     VALUES ($1, $2, 'needs_attention', $3, $4)`,
    [pub.id, revision, reason, { source }],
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
    package_unrecoverable:
      "the package files are gone and can't be rebuilt byte for byte.",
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
    // The same failed simulation request replays its logged failure.
    const failedBefore = await replayLogged(c, requestId, hash)
    if (failedBefore)
      return { ok: false as const, failure: failedBefore, replayed: true }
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
    let result
    try {
      result = await adapterFor(channel!).publish(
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
    } catch (error) {
      // A failed attempt is persisted (DV-007B3) in the append-only log,
      // not the event history: the package stays exported at the same
      // revision and the owner can retry. Without migration 0011 there is
      // no log, and the failure rolls back as in DV-007B2.
      if (!(error instanceof PublishFailure) || !(await relayLogInstalled(c)))
        throw error
      const logged = await logEntry(c, {
        publicationId: id,
        kind: "simulation_failed",
        code: "simulation-failed",
        message: error.message,
        details: {
          revision: pub.revision,
          channelId: pub.channel_id,
          adapter: "mock",
          demo: true,
        },
        requestId,
        hash,
      })
      return { ok: false as const, failure: logged, replayed: false }
    }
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
  if (!outcome.ok) {
    const o = outcome as {
      failure?: PublicationLogEntry
      reason?: AttentionReason
    }
    if (o.failure) throw simulationFailed(o.failure)
    attentionError(o.reason!)
  }
  return (outcome as Extract<typeof outcome, { ok: true }>).result
}

/** The safe-to-retry error for a (logged) failed simulation attempt. */
function simulationFailed(failure: PublicationLogEntry) {
  return new HttpError(
    502,
    "simulation-failed",
    `${failure.message} The failed attempt is in this package's history; it is still exported, so you can retry.`,
  )
}

interface LogInput {
  publicationId: string
  kind: PublicationLogKind
  code: string
  message: string
  details: Record<string, unknown>
  requestId: string | null
  hash: string | null
}

/** Appends one entry to the Relay log (migration 0011). Never changes status. */
async function logEntry(
  c: Client,
  input: LogInput,
): Promise<PublicationLogEntry> {
  const row = (
    await c.query(
      `INSERT INTO relay_publication_log (publication_id, kind, code, message, details, request_id, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        input.publicationId,
        input.kind,
        input.code,
        [...input.message].slice(0, 500).join(""),
        input.details,
        input.requestId,
        input.hash,
      ],
    )
  ).rows[0]
  return logOf(row)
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
    // Only without migration 0011 (nothing logged, rolled back as in B2).
    if (error instanceof PublishFailure)
      throw new HttpError(
        502,
        "simulation-failed",
        `${error.message} Nothing was recorded; the package is still exported, so you can retry.`,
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
    if (
      pub.status === "needs_attention" ||
      pub.status === "simulated" ||
      pub.status === "retracted"
    )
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
  // A retracted package's files may stay on disk, but they're never served.
  if (pub.status === "retracted")
    throw new HttpError(
      409,
      "package-retracted",
      "This package was retracted; its files can't be downloaded.",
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

// ---------------------------------------------------------------------------
// Retraction (DV-007B3, demo mode only)
// ---------------------------------------------------------------------------

/**
 * Retracts a package: a new, final status for a package the owner no longer
 * wants. Allowed from prepared, exported or simulated; refused from
 * needs_attention and retracted. Needs the owner's reason (plain text,
 * 1–500 characters, no links) and an explicit confirmation, a request ID
 * and the revision the owner saw. Runs under the same locks as the other
 * writes. The Tempo schedule isn't touched, and nothing was ever published,
 * so there is nothing to take down.
 */
export async function retractPublication(
  pool: pg.Pool,
  value: unknown,
  options: RelayOptions = {},
) {
  requireWrite(options.env)
  await requireInstalled(pool)
  await requireLog(pool)
  const b = fields(value, [
    "requestId",
    "publicationId",
    "expectedRevision",
    "reason",
    "confirmed",
  ])
  const requestId = uuid(b.requestId, "requestId")
  const id = uuid(b.publicationId, "publicationId")
  const expected = revisionOf(b.expectedRevision, "expectedRevision")
  if (b.confirmed !== true)
    throw invalid(
      [{ path: "confirmed", message: "Confirm the retraction." }],
      "Confirm that you want to retract this package before recording it.",
    )
  const checked = checkRetractionReason(b.reason)
  if (!checked.ok)
    throw invalid(
      [{ path: "reason", message: checked.problem }],
      checked.problem,
    )
  return transaction(pool, async (c) => {
    await advisory(c, `relay-request:${requestId}`)
    const hash = sha256(canonicalJson({ op: "retract", b }))
    const replay = await replayPublication(c, requestId, hash)
    if (replay) return replay
    const { pub } = await lockPackage(c, id)
    if (pub.revision !== expected)
      conflict(
        "stale-package",
        "This package changed since this page loaded. Reload it first.",
      )
    const refusal = retractionRefusal(pub.status as PublicationRecord["status"])
    if (refusal)
      conflict(
        pub.status === "retracted"
          ? "already-retracted"
          : "package-needs-attention",
        refusal,
      )
    const revision = (pub.revision as number) + 1
    const wasSimulated = pub.status === "simulated"
    await c.query(
      "UPDATE relay_publications SET status = 'retracted', revision = $2 WHERE id = $1",
      [id, revision],
    )
    const ev = (
      await c.query(
        `INSERT INTO relay_publication_events (publication_id, revision, kind, reason, details, request_id, request_hash)
         VALUES ($1, $2, 'retracted', $3, $4, $5, $6) RETURNING *`,
        [
          id,
          revision,
          checked.reason,
          {
            from: pub.status,
            label: wasSimulated ? RETRACTED_SIMULATED_LABEL : RETRACTED_LABEL,
            ownerConfirmed: true,
            ...(wasSimulated ? { simulationRef: pub.simulation_ref } : {}),
            note: "Nothing was ever published. The Tempo schedule is unchanged.",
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
}

// ---------------------------------------------------------------------------
// Rebuilding package files after a restore (DV-007B3, demo mode only)
// ---------------------------------------------------------------------------

/**
 * Tries to rebuild one package's files. Returns the problems that stopped
 * it (empty when the files were rebuilt byte for byte). Runs under the
 * package locks; touches the disk only when every pin verified, and
 * replaces the folder only if the rebuilt manifest checksum equals the
 * recorded one.
 */
async function attemptRebuild(
  c: Client,
  pub: Row,
  dataRoot: string,
): Promise<{ problems: string[]; manifestSha256?: string; bytes?: number }> {
  const record = await preparationRecord(c, pub.id as string)
  if (!record) return { problems: [NO_PREPARATION_RECORD] }
  const pins = await rebuildPinProblems(c, pub, dataRoot)
  const channel = channelById(pub.channel_id as string)
  if (!channel) pins.push("The channel this package pins doesn't exist.")
  if (pins.length) return { problems: pins }
  const src = (
    await c.query(
      `SELECT t.number AS ticket_number, snap.data->'ticket'->>'title' AS ticket_title,
              snap.data->'product'->>'name' AS product_name, d.byte_size
         FROM relay_publications p
         JOIN affiliate_tickets t ON t.id = p.ticket_id
         JOIN pixel_deliverables d ON d.id = p.deliverable_id
         JOIN pixel_render_jobs j ON j.id = d.render_job_id
         JOIN run_product_snapshots snap ON snap.id = j.snapshot_id
        WHERE p.id = $1`,
      [pub.id],
    )
  ).rows[0]
  const text = (
    await c.query("SELECT * FROM relay_post_texts WHERE id = $1", [
      pub.post_text_id,
    ])
  ).rows[0]
  const { file } = await deliverableFile(
    c,
    pub.deliverable_id as string,
    dataRoot,
  )
  const manifest = buildManifest({
    publicationId: pub.id as string,
    preparedAt: record.preparedAt,
    channel: {
      id: channel!.id,
      provider: channel!.provider,
      displayName: channel!.displayName,
      connectionMode: channel!.connectionMode,
    },
    platform: pub.platform as RelayPlatform,
    schedule: {
      id: pub.schedule_id as string,
      revision: pub.schedule_revision as number,
      scheduledAt: (pub.scheduled_at as Date).toISOString(),
      ownerTimeZone: record.ownerTimeZone,
      quotaDate: record.quotaDate,
    },
    ticket: {
      id: pub.ticket_id as string,
      number: src.ticket_number,
      title: src.ticket_title,
    },
    product: { id: pub.product_id as string, name: src.product_name },
    deliverable: {
      id: pub.deliverable_id as string,
      version: pub.deliverable_version as number,
      sha256: pub.deliverable_sha256 as string,
      bytes: Number(src.byte_size),
    },
    review: {
      id: pub.review_id as string,
      version: pub.review_version as number,
      checksum: pub.review_checksum as string,
    },
    decisionId: pub.decision_id as string,
    postText: {
      id: text.id,
      version: text.version,
      checksum: text.checksum,
      disclosure: text.disclosure,
    },
    affiliateUrl: pub.affiliate_url as string,
  })
  try {
    const built = await rebuildPackage(
      dataRoot,
      {
        publicationId: pub.id as string,
        manifest,
        mp4Path: file!.path,
        mp4Sha256: pub.deliverable_sha256 as string,
        mp4Bytes: Number(src.byte_size),
        postText: text.body,
      },
      pub.package_sha256 as string,
    )
    return {
      problems: [],
      manifestSha256: built.manifestSha256,
      bytes: built.bytes,
    }
  } catch (error) {
    if (error instanceof PackageError) return { problems: [error.message] }
    throw error
  }
}

function rebuildFailed(log: PublicationLogEntry) {
  return new HttpError(
    409,
    "package-unrecoverable",
    `${log.message}${log.details.flagged ? " The package now needs attention." : ""}`,
  )
}

/**
 * Rebuilds a package whose files are missing or damaged (for example after
 * restoring a backup: package files aren't backed up). Byte-identical or
 * nothing: every pin must still verify and the rebuilt manifest must
 * reproduce the recorded `package_sha256`.
 *
 * - Success: a `package_rebuilt` log entry; the status is unchanged.
 * - Failure: a `package_rebuild_failed` log entry (committed), and an open
 *   package (prepared or exported) moves to needs_attention with reason
 *   `package_unrecoverable` through the normal event path. Simulated and
 *   retracted packages are never moved by a rebuild; they're only logged.
 */
export async function rebuildPublication(
  pool: pg.Pool,
  value: unknown,
  dataRoot: string,
  options: RelayOptions = {},
) {
  requireWrite(options.env)
  await requireInstalled(pool)
  await requireLog(pool)
  const b = fields(value, ["requestId", "publicationId"])
  const requestId = uuid(b.requestId, "requestId")
  const id = uuid(b.publicationId, "publicationId")
  const outcome = await transaction(pool, async (c) => {
    await advisory(c, `relay-request:${requestId}`)
    const hash = sha256(canonicalJson({ op: "rebuild", b }))
    const prior = await replayLogged(c, requestId, hash)
    if (prior)
      return {
        ok: prior.kind === "package_rebuilt",
        log: prior,
        replayed: true,
      }
    await replayPublication(c, requestId, hash)
    const { pub } = await lockPackage(c, id)
    if (pub.status === "needs_attention")
      conflict(
        "package-needs-attention",
        "This package needs attention and can't be rebuilt: rebuilding doesn't clear that. Prepare a new package after fixing the cause.",
      )
    const state = await packageState(dataRoot, id, pub.package_sha256 as string)
    if (state.state === "intact")
      conflict(
        "nothing-to-rebuild",
        "The package files are intact; there is nothing to rebuild.",
      )
    const result = await attemptRebuild(c, pub, dataRoot)
    if (result.problems.length === 0) {
      const log = await logEntry(c, {
        publicationId: id,
        kind: "package_rebuilt",
        code: "package-rebuilt",
        message: "The package files were rebuilt byte for byte.",
        details: {
          status: pub.status,
          manifestSha256: result.manifestSha256,
          bytes: result.bytes,
          previously: state.state,
        },
        requestId,
        hash,
      })
      return { ok: true, log, replayed: false }
    }
    const open = pub.status === "prepared" || pub.status === "exported"
    const log = await logEntry(c, {
      publicationId: id,
      kind: "package_rebuild_failed",
      code: "package-unrecoverable",
      message: `The package can't be rebuilt byte for byte: ${result.problems[0]}${result.problems.length > 1 ? ` (and ${result.problems.length - 1} more)` : ""}`,
      details: {
        status: pub.status,
        problems: result.problems.slice(0, 10),
        flagged: open,
      },
      requestId,
      hash,
    })
    // An open package whose files are gone for good can never be exported
    // or simulated again; it is flagged through the normal event path.
    if (open)
      await markAttention(c, pub, "package_unrecoverable", "relay-rebuild")
    return { ok: false, log, replayed: false }
  })
  if (!outcome.ok) throw rebuildFailed(outcome.log)
  return {
    publication: publicationOf(await publicationRow(pool, id)),
    log: outcome.log,
    rebuilt: true as const,
    replayed: outcome.replayed,
  }
}

export interface RebuildReport {
  id: string
  product: string
  status: PublicationRecord["status"]
  result: "rebuilt" | "failed" | "skipped"
  message: string
}

/**
 * `yarn relay:rebuild --apply`: attempts every package whose files aren't
 * intact (and that isn't flagged). Each attempt is its own request, logged
 * like a click on "Rebuild package".
 */
export async function rebuildAll(
  pool: pg.Pool,
  dataRoot: string,
  options: RelayOptions = {},
): Promise<RebuildReport[]> {
  requireWrite(options.env)
  const { plan, products } = await rebuildDryRun(pool, dataRoot)
  const reports: RebuildReport[] = []
  for (const e of plan.entries) {
    const base = { id: e.id, product: products[e.id], status: e.status }
    if (e.verdict.action === "skip") {
      reports.push({
        ...base,
        result: "skipped",
        message:
          e.verdict.reason === "intact"
            ? "files intact"
            : "needs attention: rebuilding can't clear it",
      })
      continue
    }
    try {
      await rebuildPublication(
        pool,
        { requestId: randomUUID(), publicationId: e.id },
        dataRoot,
        options,
      )
      reports.push({
        ...base,
        result: "rebuilt",
        message: "rebuilt byte for byte",
      })
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      reports.push({ ...base, result: "failed", message: error.message })
    }
  }
  return reports
}

// ---------------------------------------------------------------------------
// History list (read-only)
// ---------------------------------------------------------------------------

export interface HistoryItem extends PublicationRecord {
  /** Failed simulation attempts and rebuilds logged for this package. */
  failedAttempts: number
  rebuilds: number
}

/**
 * Every package, newest first, with filters (status, channel, platform, the
 * date range it was prepared in — UTC dates, inclusive — and a text search
 * over ticket number, ticket title and product) and the Approval Inbox's
 * pagination: 20 per page, one extra row says whether there's more.
 */
export async function listPublications(
  db: Queryable,
  filters: HistoryFilters,
  offset: number,
  options: RelayOptions = {},
) {
  const mode = relayMode(options.env)
  const installed = await relayInstalled(db)
  if (!installed)
    return {
      mode,
      installed,
      logInstalled: false,
      items: [] as HistoryItem[],
      hasMore: false,
    }
  const logInstalled = await relayLogInstalled(db)
  const counts = logInstalled
    ? `, (SELECT count(*) FROM relay_publication_log l WHERE l.publication_id = p.id AND l.kind = 'simulation_failed')::int AS failed_attempts,
       (SELECT count(*) FROM relay_publication_log l WHERE l.publication_id = p.id AND l.kind IN ('package_rebuilt', 'package_rebuild_failed'))::int AS rebuilds`
    : ", 0 AS failed_attempts, 0 AS rebuilds"
  const rows = (
    await db.query(
      `${PUBLICATION_SELECT.replace("FROM relay_publications p", `${counts}\n  FROM relay_publications p`)}
        WHERE ($1 = '' OR p.status = $1)
          AND ($2 = '' OR p.channel_id = $2)
          AND ($3 = '' OR p.platform = $3)
          AND ($4 = '' OR p.created_at >= ($4::date)::timestamp AT TIME ZONE 'UTC')
          AND ($5 = '' OR p.created_at < (($5::date + 1)::timestamp AT TIME ZONE 'UTC'))
          AND ($6 = '' OR strpos(lower('AFT-' || lpad(t.number::text, greatest(4, length(t.number::text)), '0') || ' ' ||
                t.number::text || ' ' || t.title || ' ' || (snap.data->'product'->>'name')), lower($6)) > 0)
        ORDER BY p.created_at DESC, p.id DESC LIMIT ${HISTORY_PAGE_SIZE + 1} OFFSET $7`,
      [
        filters.status,
        filters.channel,
        filters.platform,
        filters.from,
        filters.to,
        filters.search,
        offset,
      ],
    )
  ).rows
  return {
    mode,
    installed,
    logInstalled,
    items: rows.slice(0, HISTORY_PAGE_SIZE).map((r): HistoryItem => ({
      ...publicationOf(r),
      failedAttempts: r.failed_attempts as number,
      rebuilds: r.rebuilds as number,
    })),
    hasMore: rows.length > HISTORY_PAGE_SIZE,
  }
}
