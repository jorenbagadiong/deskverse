import { createHash } from "node:crypto"

import type pg from "pg"

import type { PickDecision, PickProgress } from "@/lib/scout/picks"
import type { DeskverseDatabase } from "@/server/db/pool"
import { OrchestratorError, planRun } from "@/server/orchestrator/store"
import {
  QUILL_WORKFLOW,
  RESEARCH_WORKFLOW,
} from "@/server/orchestrator/workflows"
import { readApproval } from "@/server/higgsfield/approve"
import { latestFinish } from "@/server/higgsfield/finish"
import { readReview } from "@/server/higgsfield/review"
import { ownerVideoForScript } from "@/server/quill/owner-video"
import { loadDecisions } from "@/server/scout/picks-store"
import { verifyScoutReport } from "@/server/scout/store"
import { changeStatus, TicketError } from "@/server/tickets/repository"

/**
 * After the owner approves a top pick (Higgsfield workflow), the work
 * starts by itself: the new ticket is marked Ready, Scout researches the
 * product, and when Scout's report is in, Quill writes the script and the
 * Higgsfield shot list. Nothing here runs a task: it only plans runs, like
 * the Tickets page does. The worker (`yarn worker:start`) calls
 * advanceApprovedPicks on its loop, and the Top picks window calls it when
 * it loads, so it moves on whether or not the window is open.
 *
 * Every step is idempotent: request ids are derived from the ticket (and
 * the report), so calling it twice never starts a second run.
 *
 * When Scout or Quill stopped and the owner then changed the product (for
 * example pasted the listing details in the office), the ticket's version
 * moved past the stopped run's, so the research starts again from the new
 * product data (once per ticket version).
 */

const ACTIVE = ["queued", "running", "pausing", "paused", "cancelling"]
const DONE = ["completed", "completed_with_errors"]

const rid = (prefix: string, ...parts: string[]) =>
  `${prefix}-${createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 40)}`

export interface AdvanceOptions {
  /** Whether Scout research can run here (DESKVERSE_SCOUT_RETRIEVAL=on). */
  researchAvailable: boolean
  /** The data folder, to see finished videos and approvals. */
  dataRoot?: string
}

async function latestRun(pool: pg.Pool, ticketId: string, workflow: string) {
  return (
    await pool.query<{ id: string; status: string; ticket_version: number }>(
      "SELECT id, status, ticket_version FROM campaign_runs WHERE ticket_id = $1 AND workflow = $2 ORDER BY created_at DESC LIMIT 1",
      [ticketId, workflow],
    )
  ).rows[0]
}

/** The first problem a stopped run's tasks report, in plain words. */
async function stopReason(pool: pg.Pool, runId: string, fallback: string) {
  const row = (
    await pool.query<{ failure_message: string | null }>(
      "SELECT failure_message FROM worker_tasks WHERE run_id = $1 AND failure_message IS NOT NULL ORDER BY updated_at DESC LIMIT 1",
      [runId],
    )
  ).rows[0]
  return (row?.failure_message ?? "").slice(0, 300) || fallback
}

/** Moves one approved pick's ticket one step on, and says where it is. */
export async function advancePick(
  db: DeskverseDatabase,
  pool: pg.Pool,
  ticketId: string,
  options: AdvanceOptions,
): Promise<PickProgress> {
  const ticket = (
    await pool.query<{ status: string; version: number }>(
      "SELECT status, version FROM affiliate_tickets WHERE id = $1",
      [ticketId],
    )
  ).rows[0]
  if (!ticket)
    return { stage: "draft", message: "This pick's ticket was deleted." }
  if (ticket.status === "archived")
    return { stage: "draft", message: "This pick's ticket was archived." }

  // 1. Quill already started: report on it (unless it stopped and the
  // product changed since, which starts over at Scout).
  const quill = await latestRun(pool, ticketId, QUILL_WORKFLOW.id)
  const quillStale =
    quill !== undefined &&
    !ACTIVE.includes(quill.status) &&
    quill.ticket_version < ticket.version &&
    !(
      DONE.includes(quill.status) &&
      (
        await pool.query(
          "SELECT 1 FROM quill_scripts WHERE run_id = $1 LIMIT 1",
          [quill.id],
        )
      ).rowCount
    )
  if (quill && !quillStale) {
    if (ACTIVE.includes(quill.status))
      return { stage: "writing", runId: quill.id }
    const script = (
      await pool.query<{ id: string }>(
        "SELECT id FROM quill_scripts WHERE run_id = $1 ORDER BY created_at DESC LIMIT 1",
        [quill.id],
      )
    ).rows[0]
    if (DONE.includes(quill.status) && script) {
      // 5. Waiting for the owner's Higgsfield video (uploaded in the office).
      const video = await ownerVideoForScript(pool, script.id)
      // 6–8. Pixel's finish, Vera's check and the owner's approval
      // (started from the office; read from the data folder).
      const finish =
        video && options.dataRoot
          ? await latestFinish(options.dataRoot, script.id)
          : null
      if (
        finish &&
        finish.source.assetId === video?.assetId &&
        options.dataRoot
      ) {
        const approval = await readApproval(options.dataRoot, finish)
        if (approval)
          return { stage: "approved", runId: quill.id, scriptId: script.id }
        const review = await readReview(options.dataRoot, finish)
        return {
          stage: "finished",
          runId: quill.id,
          scriptId: script.id,
          passed: review?.passed ?? false,
        }
      }
      return video
        ? {
            stage: "video-ready",
            runId: quill.id,
            scriptId: script.id,
            problems: video.problems,
          }
        : { stage: "script-ready", runId: quill.id, scriptId: script.id }
    }
    return {
      stage: "script-stopped",
      runId: quill.id,
      message: await stopReason(
        pool,
        quill.id,
        "Quill stopped without a script.",
      ),
    }
  }

  // 2. Mark the ticket Ready (the Tickets page's Mark Ready, done for you).
  let version = ticket.version
  if (ticket.status !== "ready") {
    try {
      version = (await changeStatus(db, ticketId, version, "ready")).version
    } catch (error) {
      if (error instanceof TicketError)
        return { stage: "draft", message: error.message }
      throw error
    }
  }

  // 3. Scout's research (again, if the product changed after it ran).
  const latestResearch = await latestRun(pool, ticketId, RESEARCH_WORKFLOW.id)
  // (Only reached without a usable Quill run, so a finished research run
  // from an older version is one that led nowhere.)
  const research =
    latestResearch &&
    !ACTIVE.includes(latestResearch.status) &&
    latestResearch.ticket_version < version
      ? undefined
      : latestResearch
  if (!research) {
    if (!options.researchAvailable)
      return {
        stage: "research-off",
        message:
          "Scout's research is switched off. Set DESKVERSE_SCOUT_RETRIEVAL=on in .env.local, then restart the app and the worker.",
      }
    try {
      const { runId } = await planRun(pool, {
        ticketId,
        ticketVersion: version,
        // The first run keeps its original id; a re-run is once per version.
        requestId: latestResearch
          ? rid("pickr", ticketId, String(version))
          : rid("pickr", ticketId),
        mode: "production",
        workflow: RESEARCH_WORKFLOW.id,
        productionAvailable: false,
        verificationAllowed: false,
        availableWorkflows: [RESEARCH_WORKFLOW.id],
      })
      return { stage: "researching", runId }
    } catch (error) {
      if (error instanceof OrchestratorError && error.code === "not-ready")
        return { stage: "needs-reference", message: error.message }
      if (error instanceof OrchestratorError)
        return { stage: "draft", message: error.message }
      throw error
    }
  }
  if (ACTIVE.includes(research.status))
    return { stage: "researching", runId: research.id }

  // 4. Scout finished: start Quill from each product's newest good report.
  const reports = (
    await pool.query<{ id: string; product_id: string }>(
      "SELECT DISTINCT ON (product_id) id, product_id FROM scout_reports WHERE run_id = $1 ORDER BY product_id, created_at DESC",
      [research.id],
    )
  ).rows
  const scripts: { productId: string; reportId: string }[] = []
  for (const r of reports) {
    const verified = await verifyScoutReport(pool, r.id)
    if (verified?.intact && verified.report.status === "complete")
      scripts.push({ productId: r.product_id, reportId: r.id })
  }
  if (!DONE.includes(research.status) || scripts.length === 0)
    return {
      stage: "research-stopped",
      runId: research.id,
      message: await stopReason(
        pool,
        research.id,
        scripts.length === 0 && reports.length > 0
          ? "Scout couldn't find enough evidence for a script."
          : "Scout stopped without a report.",
      ),
    }
  try {
    const { runId } = await planRun(pool, {
      ticketId,
      ticketVersion: version,
      requestId: rid("pickq", ticketId, ...scripts.map((s) => s.reportId)),
      mode: "production",
      workflow: QUILL_WORKFLOW.id,
      productionAvailable: false,
      verificationAllowed: false,
      availableWorkflows: [QUILL_WORKFLOW.id],
      scripts,
    })
    return { stage: "writing", runId }
  } catch (error) {
    if (error instanceof OrchestratorError)
      return {
        stage: "research-stopped",
        runId: research.id,
        message: error.message,
      }
    throw error
  }
}

/**
 * Moves every approved pick on. A pick that fails is reported, never
 * thrown, so one bad ticket can't stop the others (or the worker).
 */
export async function advanceApprovedPicks(
  db: DeskverseDatabase,
  pool: pg.Pool,
  root: string,
  options: AdvanceOptions,
): Promise<Record<string, PickProgress>> {
  const decisions: Record<string, PickDecision> = await loadDecisions(root)
  const out: Record<string, PickProgress> = {}
  for (const [key, d] of Object.entries(decisions)) {
    if (d.status !== "approved") continue
    try {
      out[key] = await advancePick(db, pool, d.ticketId, {
        dataRoot: root,
        ...options,
      })
    } catch (error) {
      out[key] = {
        stage: "draft",
        message:
          error instanceof Error
            ? error.message.slice(0, 300)
            : "Something went wrong.",
      }
    }
  }
  return out
}
