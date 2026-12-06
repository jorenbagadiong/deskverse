import { randomUUID } from "node:crypto"
import path from "node:path"

import type { Page } from "@playwright/test"
import pg from "pg"

import { parseDatabaseUrl } from "../src/server/db/config"
import { readEnvFile } from "../src/server/db/env-file"
import { isScratchDatabaseName } from "../src/server/db/test-guard"
import {
  allowConsoleError,
  bodyPoint,
  expect,
  member,
  noHorizontalOverflow,
  openDetails,
  showTeam,
  officeStats,
  officeView,
  openOffice,
  test,
  trackExternalRequests,
} from "./fixtures"

/**
 * The office's Live mode (DV-002C Phase 2) against the database suite's
 * scratch database: statuses read from seeded runs, a status change between
 * polls (handoff walk and activity entry), needs-you at the inbox, the
 * worker-offline banner, a database outage, the Demo toggle, and 375 / 768 px.
 *
 * Seeding writes rows straight into the scratch database (the office never
 * writes); they are removed again afterwards. The real worker on this
 * database leaves them alone: running rows hold a lease an hour long, the
 * others aren't claimable.
 *
 * OFFICE_SCREENSHOTS=<folder> also saves screenshots for the report.
 */

const CONTROL = "http://127.0.0.1:3212"
const SHOTS = process.env.OFFICE_SCREENSHOTS
const TITLE = "Office live: cordless kettle"

async function control(
  action:
    | "worker/stop"
    | "worker/start"
    | "database/offline"
    | "database/online"
    | "database/name",
) {
  const response = await fetch(`${CONTROL}/${action}`, { method: "POST" })
  expect(response.ok, `control ${action}`).toBe(true)
  return (await response.json()) as { name?: string }
}

/** The office view (canvas, overlays and card), scrolled into view. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  await page.evaluate(() => window.scrollTo(0, 0))
  await officeView(page).screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

const card = (page: Page) => officeView(page).locator("[data-status-card]")
const modeButton = (page: Page, name: "Live" | "Demo") =>
  page
    .getByRole("radiogroup", { name: "Office mode" })
    .getByRole("radio", { name })

let pool: pg.Pool
const seeded = {
  ticketId: "",
  reference: "",
  runId: "",
  scoutRunning: "",
  pixelRunning: "",
}

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  const { name } = await control("database/name")
  if (!name || !isScratchDatabaseName(name))
    throw new Error("not the E2E scratch database")
  const parsed = parseDatabaseUrl(
    process.env.DATABASE_TEST_URL || readEnvFile().DATABASE_TEST_URL,
    "DATABASE_TEST_URL",
  )
  if (!parsed.ok) throw new Error(parsed.message)
  pool = new pg.Pool({ ...parsed.config, database: name, max: 2 })
  pool.on("error", () => {})

  const ticket = (
    await pool.query(
      "INSERT INTO affiliate_tickets (title) VALUES ($1) RETURNING id, number",
      [TITLE],
    )
  ).rows[0]
  seeded.ticketId = ticket.id
  seeded.reference = `AFT-${String(ticket.number).padStart(4, "0")}`
  seeded.runId = (
    await pool.query(
      `INSERT INTO campaign_runs (ticket_id, ticket_version, request_id, mode, workflow, status, started_at)
       VALUES ($1, 1, $2, 'production', 'office-e2e-v1', 'running', now()) RETURNING id`,
      [ticket.id, randomUUID()],
    )
  ).rows[0].id
  const task = async (
    stage: string,
    status: string,
    message: string | null = null,
  ) =>
    (
      await pool.query(
        `INSERT INTO worker_tasks (run_id, ticket_id, stage, status, resource_class, recovery_policy,
           idempotency_key, max_attempts, attempts, lease_owner, lease_expires_at, failure_kind,
           failure_message, started_at, finished_at, updated_at)
         VALUES ($1, $2, $3, $4, 'general', 'retry', $5, 3, 1,
           CASE WHEN $4 = 'running' THEN 'office-e2e' END,
           CASE WHEN $4 = 'running' THEN now() + interval '1 hour' END,
           CASE WHEN $4 = 'needs_input' THEN 'needs_input' END, $6, now(),
           CASE WHEN $4 IN ('completed', 'needs_input') THEN now() END,
           now() + interval '1 hour')
         RETURNING id`,
        [seeded.runId, ticket.id, stage, status, randomUUID(), message],
      )
    ).rows[0].id as string
  // updated_at an hour ahead: these rows are "the most recent" for their
  // stage, whatever earlier specs left in this database.
  // Scout: one product researched, one in progress (progress 1 / 2).
  await task("scout.research", "completed")
  seeded.scoutRunning = await task("scout.research", "running")
  // Pixel is rendering (the Follow handoffs test finishes it).
  seeded.pixelRunning = await task("pixel.render", "running")
  // Quill needs the owner.
  await task(
    "quill.script",
    "needs_input",
    "Pick which research report to use.",
  )
})

test.afterAll(async () => {
  if (!pool) return
  const run = [seeded.runId]
  await pool.query(
    "DELETE FROM task_attempts WHERE task_id IN (SELECT id FROM worker_tasks WHERE run_id = ANY($1::uuid[]))",
    [run],
  )
  await pool.query("DELETE FROM run_events WHERE run_id = ANY($1::uuid[])", [
    run,
  ])
  await pool.query("DELETE FROM worker_tasks WHERE run_id = ANY($1::uuid[])", [
    run,
  ])
  await pool.query("DELETE FROM campaign_runs WHERE id = ANY($1::uuid[])", [
    run,
  ])
  await pool.query("DELETE FROM ticket_events WHERE ticket_id = $1", [
    seeded.ticketId,
  ])
  await pool.query("DELETE FROM affiliate_tickets WHERE id = $1", [
    seeded.ticketId,
  ])
  await pool.end()
})

test("Live is the default: statuses, card and tooltip match the seeded runs", async ({
  page,
}) => {
  const external = trackExternalRequests(page)
  await openOffice(page, { mode: "live" })
  await expect(modeButton(page, "Live")).toBeChecked()
  await expect(
    officeView(page).locator("[data-live-tag]").first(),
  ).toContainText("updated")

  // The team list and the card read the same live data.
  await member(page, "Scout").click()
  await expect(card(page)).toHaveAttribute("data-status-card", "scout")
  await expect(card(page).locator("[data-card-right-now]")).toHaveText(
    `Researching ${seeded.reference} · ${TITLE}`,
  )
  await expect(card(page).locator("[data-card-ticket]")).toHaveAttribute(
    "href",
    `/tickets/${seeded.ticketId}`,
  )
  await expect(card(page).getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "1",
  )
  await expect(card(page).getByText("Working", { exact: true })).toBeVisible()
  await shot(page, "live-status-card")
  // The drawer (More): simulated controls are hidden in Live.
  await openDetails(page)
  await expect(
    page.getByText("Live: statuses come from your tickets."),
  ).toBeVisible()
  await expect(
    page.getByRole("heading", { name: "Simulated actions" }),
  ).toHaveCount(0)
  await expect(
    page.getByRole("heading", { name: "Set state directly" }),
  ).toHaveCount(0)
  await shot(page, "drawer-open")
  // Escape closes the drawer first, then the card.
  await page.keyboard.press("Escape")
  await expect(card(page)).toBeVisible()

  // Tooltip on hover agrees.
  await card(page).getByRole("button", { name: /Close/ }).click()
  await page.getByRole("radio", { name: "Scout's office", exact: true }).click()
  await page.waitForTimeout(800)
  const at = await bodyPoint(page, "Scout")
  await page.mouse.move(at.x, at.y)
  const tip = officeView(page).locator("[data-office-tooltip]")
  await expect(tip).toContainText("Working")
  await page.mouse.move(5, 5)

  await page.getByRole("radio", { name: "Entire office", exact: true }).click()
  await page.waitForTimeout(800)
  await shot(page, "live-entire-office")
  expect(external).toEqual([])
})

test("needs you: Quill waits at the reception inbox with the reason", async ({
  page,
}) => {
  await openOffice(page, { mode: "live" })
  await member(page, "Quill").click()
  await expect(card(page)).toContainText("Pick which research report to use.")
  await expect(card(page).locator("[data-card-location]")).toHaveText(
    "Reception · approval inbox",
    { timeout: 30_000 },
  )
  await card(page).getByRole("button", { name: /Close/ }).click()
  await page.getByRole("radio", { name: "Operations", exact: true }).click()
  await page.waitForTimeout(800)
  await shot(page, "live-needs-you-inbox")
})

test("a status change between polls: an activity entry and a handoff walk", async ({
  page,
}) => {
  await openOffice(page, { mode: "live" })
  await expect(
    officeView(page).locator("[data-live-tag]").first(),
  ).toContainText("updated")
  await member(page, "Scout").click()
  await expect(card(page).locator("[data-card-right-now]")).toContainText(
    "Researching",
  )
  // The worker finishes Scout's task.
  await pool.query(
    `UPDATE worker_tasks SET status = 'completed', lease_owner = NULL, lease_expires_at = NULL,
       finished_at = now() + interval '2 seconds', updated_at = now() + interval '1 hour' WHERE id = $1`,
    [seeded.scoutRunning],
  )
  const activity = page.getByRole("region", { name: "Activity" })
  await expect(activity).toContainText(
    `Scout finished ${seeded.reference} and is taking it to Quill.`,
  )
  await expect(activity).toContainText("Scout is now completed")
  // After celebrating, off to Quill's door with the folder…
  await expect(card(page).locator("[data-card-location]")).toHaveText(
    "Walking to the next office",
  )
  // Frame rate while walking (the renderer's own frame intervals).
  const start = (await officeStats(page)).frames
  await page.waitForTimeout(1_000)
  const stats = await officeStats(page)
  const recent = stats.frameMs.slice(-Math.min(60, stats.frames - start))
  const sorted = [...recent].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  const p95 = sorted[Math.floor(sorted.length * 0.95)]
  console.log(
    `[office] walking: ${recent.length} frames in 1 s, median ${median?.toFixed(1)} ms (${(1000 / median).toFixed(1)} fps), p95 ${p95?.toFixed(1)} ms`,
  )
  expect(recent.length).toBeGreaterThan(10)
  // A clear view of the walk: close the card for a moment.
  await card(page).getByRole("button", { name: /Close/ }).click()
  await page.waitForTimeout(1_800)
  await shot(page, "live-handoff-walk")
  await member(page, "Scout").click()
  await expect(card(page).locator("[data-card-location]")).toHaveText(
    "Hallway · outside Quill's office",
    { timeout: 30_000 },
  )
  // …and back.
  await expect(card(page).locator("[data-card-location]")).toHaveText(
    /^At workstation/,
    { timeout: 30_000 },
  )
})

test("worker offline: the banner, and the pipeline idles in its offices", async ({
  page,
}) => {
  await openOffice(page, { mode: "live" })
  await control("worker/stop")
  try {
    const banner = officeView(page).locator("[data-worker-offline]")
    await expect(banner).toContainText("Worker offline", { timeout: 40_000 })
    await expect(banner).toContainText("yarn worker:start")
    await member(page, "Quill").click()
    await expect(card(page).locator("[data-card-right-now]")).toContainText(
      "Worker offline",
    )
    await expect(card(page).locator("[data-card-location]")).toHaveText(
      /^(At workstation|Walking to the workstation)/,
    )
    await shot(page, "live-worker-offline")
  } finally {
    await control("worker/start")
  }
  await expect(officeView(page).locator("[data-worker-offline]")).toHaveCount(
    0,
    { timeout: 40_000 },
  )
})

test("the toggle switches to Demo (simulated controls) and back, announcing it", async ({
  page,
}) => {
  await openOffice(page, { mode: "live" })
  await modeButton(page, "Demo").click()
  await expect(modeButton(page, "Demo")).toBeChecked()
  const region = page.locator("p[aria-live='polite'].sr-only").first()
  await expect(region).toHaveText("Demo mode: statuses are simulated.")
  await openDetails(page, "Quill")
  await expect(
    page.getByRole("heading", { name: "Simulated actions" }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Assign sample task" }).click()
  await expect(page.locator("[data-status-message]")).toContainText("Drafting")
  await modeButton(page, "Live").click()
  await expect(region).toHaveText("Live mode: statuses come from your tickets.")
  await expect(
    officeView(page).locator("[data-live-tag]").first(),
  ).toContainText("updated")
  await expect(
    page.getByRole("heading", { name: "Simulated actions" }),
  ).toHaveCount(0)
})

test("a database outage falls back to Demo with one line saying why", async ({
  page,
}) => {
  allowConsoleError(page, /503/)
  await openOffice(page, { mode: "live" })
  await control("database/offline")
  try {
    await expect(officeView(page).locator("[data-office-notice]")).toHaveText(
      "Database not running: showing demo",
      { timeout: 20_000 },
    )
    await expect(modeButton(page, "Demo")).toBeChecked()
    await shot(page, "demo-fallback")
  } finally {
    await control("database/online")
  }
})

test("endpoint timing and payload over HTTP (seeded database)", async ({
  request,
}) => {
  const times: number[] = []
  let bytes = 0
  await request.get("/api/office/state")
  for (let i = 0; i < 100; i++) {
    const started = performance.now()
    const response = await request.get("/api/office/state")
    const body = await response.body()
    times.push(performance.now() - started)
    expect(response.status()).toBe(200)
    expect(response.headers()["cache-control"]).toBe("no-store")
    bytes = body.byteLength
  }
  times.sort((a, b) => a - b)
  console.log(
    `[office] GET /api/office/state over HTTP: p50 ${times[50].toFixed(1)} ms, p95 ${times[95].toFixed(1)} ms, payload ${bytes} bytes`,
  )
  expect(times[95]).toBeLessThan(500)
})

test("Follow handoffs: the camera glides after a handoff walk, then comes back", async ({
  page,
}) => {
  await openOffice(page, { mode: "live" })
  await expect(
    officeView(page).locator("[data-live-tag]").first(),
  ).toContainText("updated")
  const cameraAt = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            __deskverseOffice: { camera: { cx: number; cy: number } }
          }
        ).__deskverseOffice.camera,
    )
  await page.waitForTimeout(800)
  const before = await cameraAt()
  await page.getByRole("switch", { name: /Follow handoffs/ }).click()
  await pool.query(
    `UPDATE worker_tasks SET status = 'completed', lease_owner = NULL, lease_expires_at = NULL,
       finished_at = now() + interval '3 seconds', updated_at = now() + interval '1 hour' WHERE id = $1`,
    [seeded.pixelRunning],
  )
  // Pixel celebrates, then walks to Vera's door: the camera goes along…
  await expect
    .poll(async () => (await cameraAt()).cx, { timeout: 30_000 })
    .not.toBeCloseTo(before.cx, 0)
  // …and comes back once the walk is over.
  await expect
    .poll(
      async () => {
        const now = await cameraAt()
        return Math.abs(now.cx - before.cx) + Math.abs(now.cy - before.cy)
      },
      { timeout: 40_000 },
    )
    .toBeLessThan(1)
})

for (const width of [375, 768] as const)
  test(`fits ${width} px in Live mode`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 1024 })
    await openOffice(page, { mode: "live" })
    // Phones keep Live/Demo in the "⋯" menu.
    if (width < 768)
      await page.getByRole("button", { name: "Office menu" }).click()
    await expect(modeButton(page, "Live")).toBeVisible()
    if (width < 768) await page.keyboard.press("Escape")
    await expect(
      officeView(page).locator("[data-live-tag]").first(),
    ).toContainText("updated")
    expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
    expect(
      await page.evaluate(
        () => document.scrollingElement!.scrollHeight <= innerHeight,
      ),
    ).toBe(true)
    await showTeam(page)
    await member(page, "Scout").click()
    await expect(card(page)).toBeVisible()
    await expect(card(page)).toBeInViewport()
    await page.evaluate(() => window.scrollTo(0, 0))
    await shot(page, `live-${width}`)
  })
