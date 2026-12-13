import "server-only"

import type pg from "pg"

import {
  buildOfficeLiveState,
  emptyRows,
  STAGES,
  type LiveEventRow,
  type LiveRows,
  type LiveTaskRow,
  type OfficeLiveState,
} from "@/lib/office-live-state"
import { pendingApprovals } from "@/server/approvals/store"
import type { Queryable } from "@/server/orchestrator/canonical"
import { campaignWorkerAvailable } from "@/server/orchestrator/store"
import { packageFolderExists } from "@/server/relay/package"

/**
 * Reads what the office shows in Live mode (DV-002C Phase 2).
 *
 * Read-only by construction: every query runs inside one
 * `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` transaction (a
 * consistent snapshot in which PostgreSQL refuses any write), and nothing
 * here issues INSERT, UPDATE, DELETE or DDL. A handful of bounded queries,
 * never one per employee. Missing tables (a database still at migration
 * 0009, or an empty one) are detected with to_regclass() first and skipped,
 * so no query can fail on them. Rows are mapped in src/lib/office-live-state.ts.
 */

const TABLES = {
  tickets: ["affiliate_tickets", "ticket_events"],
  orchestrator: [
    "campaign_runs",
    "worker_tasks",
    "run_events",
    "task_attempts",
  ],
  workers: ["orchestrator_workers"],
  approvals: [
    "pixel_deliverables",
    "pixel_render_jobs",
    "run_product_snapshots",
    "vera_reviews",
    "approval_decisions",
  ],
  tempo: ["tempo_schedules", "tempo_settings"],
  relay: ["relay_publications"],
  // Migration 0011: failed attempts and rebuilds are logged here.
  relayLog: ["relay_publication_log"],
} as const

type Presence = LiveRows["tables"]

async function presence(db: Queryable): Promise<Presence> {
  const names = Object.values(TABLES).flat()
  const { rows } = await db.query(
    "SELECT name, to_regclass('public.' || name) IS NOT NULL AS present FROM unnest($1::text[]) AS name",
    [names],
  )
  const present = new Set(
    rows.filter((r) => r.present).map((r) => r.name as string),
  )
  const all = (list: readonly string[]) => list.every((n) => present.has(n))
  return {
    tickets: all(TABLES.tickets),
    orchestrator: all(TABLES.tickets) && all(TABLES.orchestrator),
    workers: all(TABLES.workers),
    approvals: all(TABLES.tickets) && all(TABLES.approvals),
    tempo: all(TABLES.tempo),
    relay: all(TABLES.relay),
  }
}

/** Whether Relay's log table (migration 0011) exists; read apart from `tables`. */
async function relayLogPresent(db: Queryable) {
  return (
    await db.query(
      "SELECT to_regclass('public.relay_publication_log') IS NOT NULL AS ok",
    )
  ).rows[0].ok as boolean
}

const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString()

/**
 * The most relevant task per stage: running first, then the ones that need
 * the owner (needs_input, blocked, unless a newer run on the same ticket
 * replaced them), then the most recently updated. One
 * DISTINCT ON pass over the four pipeline stages, plus cheap counts of the
 * same stage's tasks in that run (worker_tasks_run_idx).
 */
async function stageTasks(db: Queryable): Promise<LiveTaskRow[]> {
  const { rows } = await db.query(
    `WITH relevant AS (
       SELECT DISTINCT ON (t.stage) t.id, t.stage, t.status, t.ticket_id, t.run_id, t.snapshot_id,
         t.failure_message, t.attempts, t.max_attempts, t.updated_at, t.finished_at, t.created_at
       FROM worker_tasks t
       WHERE t.stage = ANY($1::text[])
         -- A question the owner already answered by starting over (a newer
         -- run with a task for the same ticket and stage) no longer needs them.
         AND NOT (t.status IN ('needs_input', 'blocked') AND EXISTS (
           SELECT 1 FROM worker_tasks n WHERE n.ticket_id = t.ticket_id AND n.stage = t.stage
             AND n.run_id <> t.run_id AND n.created_at > t.created_at))
       ORDER BY t.stage,
         CASE t.status WHEN 'running' THEN 0 WHEN 'needs_input' THEN 1 WHEN 'blocked' THEN 1 ELSE 2 END,
         t.updated_at DESC, t.id DESC
     )
     SELECT r.*, a.number AS ticket_number, a.title AS ticket_title,
       (r.status = 'blocked' AND EXISTS (
         SELECT 1 FROM worker_tasks p WHERE p.run_id = r.run_id AND p.status = 'needs_input'
           AND p.snapshot_id IS NOT DISTINCT FROM r.snapshot_id)) AS owner_action,
       (r.status = 'failed' AND EXISTS (
         SELECT 1 FROM worker_tasks n WHERE n.ticket_id = r.ticket_id AND n.stage = r.stage
           AND n.created_at > r.created_at)) AS superseded,
       c.done AS run_done, c.total AS run_total
     FROM relevant r
     JOIN affiliate_tickets a ON a.id = r.ticket_id
     CROSS JOIN LATERAL (
       SELECT count(*) FILTER (WHERE s.status = 'completed')::int AS done, count(*)::int AS total
       FROM worker_tasks s WHERE s.run_id = r.run_id AND s.stage = r.stage) c`,
    [STAGES],
  )
  return rows.map((r) => ({
    id: r.id,
    stage: r.stage,
    status: r.status,
    ticketId: r.ticket_id,
    ticketNumber: r.ticket_number,
    ticketTitle: r.ticket_title,
    failureMessage: r.failure_message,
    ownerAction: r.owner_action,
    superseded: r.superseded,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    updatedAt: iso(r.updated_at)!,
    finishedAt: iso(r.finished_at),
    runDone: r.run_done,
    runTotal: r.run_total,
  }))
}

/** The newest completed task per stage (handoff detection). */
async function completions(db: Queryable) {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (stage) stage, id, finished_at FROM worker_tasks
      WHERE status = 'completed' AND finished_at IS NOT NULL AND stage = ANY($1::text[])
      ORDER BY stage, finished_at DESC, id DESC`,
    [STAGES],
  )
  return rows.map((r) => ({
    stage: r.stage as string,
    taskId: r.id as string,
    finishedAt: iso(r.finished_at)!,
  }))
}

/**
 * Recent events for each stage's ticket: at most four each from run_events
 * (that stage's tasks), task_attempts (that stage's tasks) and ticket_events
 * (the ticket), all index-bounded per ticket.
 */
async function events(
  db: Queryable,
  tasks: LiveTaskRow[],
): Promise<LiveEventRow[]> {
  if (tasks.length === 0) return []
  const { rows } = await db.query(
    `SELECT p.stage, e.source, e.kind, e.at, e.ref, e.attempt
     FROM unnest($1::uuid[], $2::text[]) AS p(ticket_id, stage)
     CROSS JOIN LATERAL (
       (SELECT 'run' AS source, r.type AS kind, r.created_at AS at, r.id::text AS ref, NULL::int AS attempt
          FROM campaign_runs c JOIN run_events r ON r.run_id = c.id
          JOIN worker_tasks w ON w.id = r.task_id
         WHERE c.ticket_id = p.ticket_id AND w.stage = p.stage
         ORDER BY r.id DESC LIMIT 4)
       UNION ALL
       (SELECT 'attempt', a.outcome, coalesce(a.finished_at, a.started_at), a.id::text, a.attempt_number
          FROM worker_tasks w JOIN task_attempts a ON a.task_id = w.id
         WHERE w.ticket_id = p.ticket_id AND w.stage = p.stage
         ORDER BY a.id DESC LIMIT 4)
       UNION ALL
       (SELECT 'ticket', t.type, t.created_at, t.id::text, NULL::int
          FROM ticket_events t WHERE t.ticket_id = p.ticket_id
         ORDER BY t.created_at DESC, t.id DESC LIMIT 4)
     ) e`,
    [tasks.map((t) => t.ticketId), tasks.map((t) => t.stage)],
  )
  return rows.map((r) => ({
    stage: r.stage,
    source: r.source,
    kind: r.kind,
    at: iso(r.at)!,
    ref: r.ref,
    attempt: r.attempt,
  }))
}

async function tempo(db: Queryable): Promise<LiveRows["tempo"]> {
  const row = (
    await db.query(
      `SELECT
         count(*) FILTER (WHERE status = 'scheduled' AND invalidated_at IS NULL)::int AS active,
         min(scheduled_at) FILTER (WHERE status = 'scheduled' AND invalidated_at IS NULL AND scheduled_at > now()) AS next,
         max(updated_at) AS changed_at,
         (array_agg(id ORDER BY created_at DESC, id DESC))[1] AS newest_id,
         max(created_at) AS newest_at,
         (SELECT owner_time_zone FROM tempo_settings WHERE id = 1) AS settings_zone,
         (array_agg(owner_time_zone ORDER BY created_at DESC))[1] AS schedule_zone
       FROM tempo_schedules`,
    )
  ).rows[0]
  return {
    active: row.active,
    next: iso(row.next),
    changedAt: iso(row.changed_at),
    newest:
      row.newest_id && row.newest_at
        ? { id: row.newest_id, createdAt: iso(row.newest_at)! }
        : null,
    timeZone: row.settings_zone ?? row.schedule_zone ?? null,
  }
}

async function relay(
  db: Queryable,
  dataRoot?: string,
): Promise<LiveRows["relay"]> {
  const row = (
    await db.query(
      `SELECT
         count(*) FILTER (WHERE status = 'prepared')::int AS prepared,
         count(*) FILTER (WHERE status = 'exported')::int AS exported,
         count(*) FILTER (WHERE status = 'simulated')::int AS simulated,
         count(*) FILTER (WHERE status = 'needs_attention')::int AS needs_attention,
         count(*) FILTER (WHERE status = 'retracted')::int AS retracted,
         (array_agg(id ORDER BY created_at DESC, id DESC))[1] AS newest_id,
         max(created_at) AS newest_at
       FROM relay_publications`,
    )
  ).rows[0]
  // Both of these exist only from migration 0011 / need the data folder, and
  // each degrades to "none": a database at 0010 simply has no log.
  const failedAttempts = (await relayLogPresent(db))
    ? ((
        await db.query(
          `SELECT count(DISTINCT p.id)::int AS n
             FROM relay_publications p
             JOIN relay_publication_log l ON l.publication_id = p.id
            WHERE p.status IN ('prepared', 'exported') AND l.kind = 'simulation_failed'`,
        )
      ).rows[0].n as number)
    : 0
  const missingFiles = dataRoot
    ? await missingPackages(db, dataRoot)
    : undefined
  return {
    counts: {
      prepared: row.prepared,
      exported: row.exported,
      simulated: row.simulated,
      needs_attention: row.needs_attention,
      retracted: row.retracted,
    },
    failedAttempts,
    ...(missingFiles === undefined ? {} : { missingFiles }),
    newest:
      row.newest_id && row.newest_at
        ? { id: row.newest_id, createdAt: iso(row.newest_at)! }
        : null,
  }
}

/**
 * Packages (prepared, exported or simulated) whose folder is missing from
 * the data folder, so they need rebuilding. A cheap, bounded, read-only
 * probe: one `stat` per package, at most 200, no hashing.
 */
async function missingPackages(db: Queryable, dataRoot: string) {
  const { rows } = await db.query(
    `SELECT id FROM relay_publications
      WHERE status IN ('prepared', 'exported', 'simulated')
      ORDER BY created_at DESC, id LIMIT 200`,
  )
  let missing = 0
  for (const r of rows)
    if (!(await packageFolderExists(dataRoot, r.id as string))) missing++
  return missing
}

/** All rows for one office snapshot, from one read-only transaction. */
export async function readOfficeRows(
  db: Queryable,
  dataRoot?: string,
): Promise<LiveRows> {
  const now = iso((await db.query("SELECT now() AS now")).rows[0].now as Date)!
  const tables = await presence(db)
  const rows = { ...emptyRows(now), tables }
  if (tables.workers) rows.workerOnline = await campaignWorkerAvailable(db)
  if (tables.orchestrator) {
    rows.tasks = await stageTasks(db)
    rows.completions = await completions(db)
    rows.events = await events(db, rows.tasks)
  }
  if (tables.approvals) rows.approvals = await pendingApprovals(db)
  if (tables.tempo) rows.tempo = await tempo(db)
  if (tables.relay) rows.relay = await relay(db, dataRoot)
  return rows
}

/**
 * The office state, read in one READ ONLY transaction on its own pooled
 * connection. Errors (the database stopping mid-read) propagate to the
 * route's error mapping (a 503 the client treats as "use Demo").
 */
export async function readOfficeState(
  pool: pg.Pool,
  dataRoot?: string,
): Promise<OfficeLiveState> {
  const client = await pool.connect()
  let failed = false
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    const rows = await readOfficeRows(client, dataRoot)
    await client.query("COMMIT")
    return buildOfficeLiveState(rows)
  } catch (error) {
    failed = true
    await client.query("ROLLBACK").catch(() => {})
    throw error
  } finally {
    // A connection that failed mid-transaction is discarded, not reused.
    client.release(failed)
  }
}
