import type { APIRequestContext, Page } from "@playwright/test"

import { CHECKLIST } from "../src/lib/approvals/policy"
import { formatTicketNumber } from "../src/lib/tickets/types"
import {
  allowConsoleError,
  expect,
  noHorizontalOverflow,
  test,
} from "./fixtures"
import { seeded, waitRun } from "./vera-support"

/**
 * Tempo scheduling UI (DV-007A Phase C) on the database E2E server: a
 * scratch database, temporary media and a real worker. Four real approved
 * videos (Pixel MP4 + Vera review + explicit human approval).
 */

test.describe.configure({ mode: "serial", timeout: 300_000 })
const rid = () => crypto.randomUUID()
const CONTROL = "http://127.0.0.1:3212"
const OWNER = "Asia/Manila"
const DAY = 86_400_000
const checklist = Object.fromEntries(
  Object.keys(CHECKLIST).map((k) => [k, true]),
)

type Video = {
  id: string
  ticketId: string
  productId: string
  ref: string
  title: string
}
const v: Record<"one" | "two" | "three" | "four", Video> = {} as never

const manila = (t: number) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: OWNER,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(t)
const day = (n: number) => manila(Date.now() + n * DAY)
/** The i-th distinct Monday–Friday owner date from 14 days ahead (one per test write, so owner days never collide). */
function weekday(i: number) {
  const out: string[] = []
  for (let n = 14; out.length <= i; n++) {
    const d = day(n)
    const w = new Date(`${d}T12:00:00Z`).getUTCDay()
    if (w >= 1 && w <= 5) out.push(d)
  }
  return out[i]
}
function nextFallBack() {
  const off = (t: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
        .formatToParts(t)
        .map((x) => [x.type, x.value]),
    )
    return (
      (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - t) / 60000
    )
  }
  const now = new Date()
  for (let i = 1; i < 366; i++) {
    const t = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + i,
      17,
    )
    if (off(t) < off(t - DAY)) return new Date(t).toISOString().slice(0, 10)
  }
  throw new Error("no fall-back transition")
}

async function decide(
  request: APIRequestContext,
  id: string,
  kind: "approved" | "withdrawn",
) {
  const live = await (await request.get(`/api/approvals/${id}`)).json()
  const r = await request.post(`/api/approvals/${id}/decisions`, {
    data: {
      requestId: rid(),
      expectedDecisionId: live.decision?.id ?? null,
      reviewId: kind === "withdrawn" ? live.decision.review_id : live.review.id,
      kind,
      notes: "",
      reason: kind === "approved" ? "" : "Tempo E2E",
      checklist: kind === "approved" ? checklist : null,
      revision: null,
    },
  })
  expect(r.status(), await r.text()).toBe(200)
}

async function approvedVideo(
  request: APIRequestContext,
  title: string,
  platform: string,
): Promise<Video> {
  const t = await seeded(request, title, 3, "owned", true, platform)
  const product = (
    await (await request.get(`/api/tickets/${t.id}/videos`)).json()
  ).products[0]
  const render = await request.post(`/api/tickets/${t.id}/runs`, {
    data: {
      requestId: rid(),
      ticketVersion: t.version,
      mode: "production",
      workflow: "pixel-render-v1",
      renders: [
        {
          productId: t.productId,
          scriptId: product.scripts[0].scriptId,
          assetIds: product.images.map((a: { assetId: string }) => a.assetId),
          rightsAcknowledged: true,
        },
      ],
    },
  })
  expect(render.status(), await render.text()).toBe(201)
  await waitRun(request, t.id, "pixel-render-v1")
  const id = (await (await request.get(`/api/tickets/${t.id}/videos`)).json())
    .deliverables[0].id as string
  const review = await request.post(`/api/tickets/${t.id}/runs`, {
    data: {
      requestId: rid(),
      ticketVersion: t.version,
      mode: "production",
      workflow: "vera-review-v1",
      reviews: [{ productId: t.productId, deliverableId: id }],
    },
  })
  expect(review.status(), await review.text()).toBe(201)
  await waitRun(request, t.id, "vera-review-v1")
  await decide(request, id, "approved")
  const ticket = (await (await request.get(`/api/tickets/${t.id}`)).json())
    .ticket
  return {
    id,
    ticketId: t.id,
    productId: t.productId,
    ref: formatTicketNumber(ticket.number),
    title,
  }
}

const announced = (page: Page) => page.locator("#tempo-announcer")
const candidates = (page: Page) =>
  page.getByRole("region", { name: "Approved videos" })

async function findCandidate(page: Page, video: Video) {
  const panel = candidates(page)
  await panel.getByLabel("Ticket or product").fill(video.title)
  await panel.getByRole("button", { name: "Search" }).click()
  const item = panel.getByRole("listitem").filter({ hasText: video.ref })
  await expect(item).toHaveCount(1)
  return item
}

async function openForm(page: Page, video: Video) {
  const item = await findCandidate(page, video)
  await item.getByRole("button", { name: "Check eligibility" }).click()
  await expect(
    item.getByText("Eligible now (verified by the server)"),
  ).toBeVisible()
  await item.getByRole("button", { name: "Schedule…" }).click()
  return page.getByRole("article", { name: /^Schedule / })
}

async function fill(
  form: ReturnType<Page["getByRole"]>,
  date: string,
  time: string,
  zone = OWNER,
) {
  await form.getByLabel("Time zone (IANA)").fill(zone)
  await form.getByLabel("Date").fill(date)
  await form.getByLabel("Local time").fill(time)
}

async function confirm(
  page: Page,
  form: ReturnType<Page["getByRole"]>,
  trigger: RegExp,
  button: string,
) {
  await form.getByRole("button", { name: trigger }).click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText(
    /Scheduled never means Published|rechecked/,
  )
  await dialog.getByRole("button", { name: button }).click()
}

const scheduleButton = (page: Page, region: string, video: Video) =>
  page
    .getByRole("region", { name: region })
    .getByRole("button", { name: new RegExp(video.ref) })
const detail = (page: Page) =>
  page
    .locator("article")
    .filter({ has: page.getByRole("button", { name: "Close details" }) })

const schedulesOf = async (
  request: APIRequestContext,
  video: Video,
  status = "scheduled",
) =>
  (
    await (
      await request.get(
        `/api/schedule?ticketId=${video.ticketId}&status=${status}`,
      )
    ).json()
  ).items as {
    id: string
    revision: number
    decisionId: string
    state: string
    invalidationReason: string | null
  }[]

test("prepares four real approved videos (TikTok ×3, YouTube Shorts ×1)", async ({
  request,
}) => {
  test.setTimeout(900_000)
  v.one = await approvedVideo(request, "Tempo E2E one", "tiktok")
  v.two = await approvedVideo(request, "Tempo E2E two", "youtube_shorts")
  v.three = await approvedVideo(request, "Tempo E2E three", "tiktok")
  v.four = await approvedVideo(request, "Tempo E2E four", "tiktok")
})

test("starts empty, explains the one-per-day default and saves the owner zone", async ({
  page,
}) => {
  await page.goto("/tickets")
  await page.getByRole("link", { name: "Schedule", exact: true }).click()
  await expect(page).toHaveURL(/\/schedule$/)
  const prefs = page.getByRole("region", { name: "Scheduling preferences" })
  await expect(
    prefs.getByText("one video per day across all platforms"),
  ).toBeVisible()
  await prefs.getByLabel("Owner time zone (IANA)").fill(OWNER)
  await prefs.getByRole("button", { name: "Save preferences" }).click()
  await expect(announced(page)).toHaveText("Preferences saved.")
  await expect(page.getByText(`Owner time zone ${OWNER}`)).toBeVisible()
  await expect(
    page.getByRole("region", { name: "Needs Attention" }),
  ).toContainText("No schedules need attention.")
  await expect(
    page.getByRole("region", { name: "Due — Awaiting Relay" }),
  ).toContainText("No schedule has reached its time.")
  await expect(page.getByRole("region", { name: "Upcoming" })).toContainText(
    "No upcoming schedules.",
  )
  await page.getByRole("button", { name: "Agenda", exact: true }).click()
  await expect(page.getByText(/Nothing scheduled in/)).toBeVisible()
})

test("shows server-verified eligibility, and blockers for an ineligible approved video", async ({
  page,
  request,
}) => {
  const original = (
    await (await request.get(`/api/tickets/${v.four.ticketId}`)).json()
  ).ticket.products[0].description
  const patch = (description: string) =>
    request.patch(
      `/api/tickets/${v.four.ticketId}/products/${v.four.productId}`,
      { data: { description } },
    )
  expect((await patch(`${original} (edited)`)).status()).toBe(200)
  await page.goto("/schedule")
  const item = await findCandidate(page, v.four)
  await item.getByRole("button", { name: "Check eligibility" }).click()
  await expect(item.getByText("Not schedulable now")).toBeVisible()
  await expect(item.getByText("Product or ticket inputs changed")).toBeVisible()
  await expect(item.getByRole("button", { name: "Schedule…" })).toHaveCount(0)
  expect((await patch(original)).status()).toBe(200)
  await page.reload()
  const again = await findCandidate(page, v.four)
  await again.getByRole("button", { name: "Check eligibility" }).click()
  await expect(
    again.getByText("Eligible now (verified by the server)"),
  ).toBeVisible()
})

test("schedules a video after an availability preview and confirmation", async ({
  page,
}) => {
  await page.goto("/schedule")
  const form = await openForm(page, v.one)
  await fill(form, day(10), "10:00")
  await form.getByRole("button", { name: "Check availability" }).click()
  const preview = form.getByRole("region", { name: "Availability preview" })
  await expect(preview).toContainText("Preview only: it reserves nothing")
  await expect(preview).toContainText(`owner day ${day(10)}`)
  await expect(preview).toContainText("1 per owner day across all platforms")
  await confirm(page, form, /^Schedule…$/, "Confirm schedule")
  await expect(announced(page)).toContainText("scheduled for")
  await expect(announced(page)).toContainText("Scheduled — Not Published")
  await expect(scheduleButton(page, "Upcoming", v.one)).toContainText(
    "Scheduled — Not Published",
  )
})

test("refuses a second platform on a full owner day and offers slot suggestions", async ({
  page,
  request,
}) => {
  // The server deliberately answers 409 here; browsers log every non-2xx fetch.
  allowConsoleError(page, /status of 409/)
  await page.goto("/schedule")
  const form = await openForm(page, v.two)
  await fill(form, day(10), "15:00")
  await form.getByRole("button", { name: "Check availability" }).click()
  const preview = form.getByRole("region", { name: "Availability preview" })
  await expect(preview).toContainText(
    "That day already has 1 of 1 scheduled videos.",
  )
  // The server refuses even if the owner confirms anyway.
  await confirm(page, form, /^Schedule…$/, "Confirm schedule")
  await expect(form.getByRole("alert")).toContainText("1 of 1")
  const suggestion = preview.getByRole("button", { name: /^Use / }).first()
  await expect(suggestion).toBeVisible()
  await suggestion.click()
  await form.getByRole("button", { name: "Check availability" }).click()
  await expect(
    form.getByRole("region", { name: "Availability preview" }),
  ).toContainText("Available:")
  await confirm(page, form, /^Schedule…$/, "Confirm schedule")
  await expect(announced(page)).toContainText("scheduled for")
  const [two] = await schedulesOf(request, v.two)
  expect(two).toBeTruthy()
})

test("an uncertain response is retried with the same request ID and can't duplicate", async ({
  page,
  request,
}) => {
  allowConsoleError(page, /Failed to load resource/)
  let dropped = false
  await page.route("**/api/schedule", async (route) => {
    if (route.request().method() === "POST" && !dropped) {
      dropped = true
      await route.fetch() // the server commits…
      return route.abort("failed") // …but the browser never sees the answer
    }
    return route.continue()
  })
  await page.goto("/schedule")
  const form = await openForm(page, v.three)
  await fill(form, day(12), "10:00")
  await confirm(page, form, /^Schedule…$/, "Confirm schedule")
  await expect(form.getByRole("alert")).toContainText(
    "may or may not have been saved",
  )
  await confirm(page, form, /^Schedule…$/, "Confirm schedule")
  await expect(announced(page)).toContainText("scheduled for")
  expect(dropped).toBe(true)
  expect(await schedulesOf(request, v.three)).toHaveLength(1)
})

test("lists exactly the conflicting schedules and requires acknowledgement before marking them", async ({
  page,
}) => {
  // The server deliberately answers 409 here; browsers log every non-2xx fetch.
  allowConsoleError(page, /status of 409/)
  await page.goto("/schedule")
  await page.getByRole("button", { name: "Edit preferences" }).click()
  const prefs = page.getByRole("region", { name: "Scheduling preferences" })
  await prefs.getByRole("button", { name: "Add window" }).click() // Mon–Fri 18:00–21:00
  await prefs.getByRole("button", { name: "Save preferences" }).click()
  const alert = prefs.getByRole("alert")
  await expect(alert).toContainText("no longer fit the new preferences")
  await expect(alert.getByRole("listitem")).toHaveCount(3)
  await expect(alert).toContainText("outside the new windows")
  const save = alert.getByRole("button", {
    name: "Save and mark 3 Needs Attention",
  })
  await expect(save).toBeDisabled()
  await alert.getByRole("checkbox").check()
  await save.click()
  await expect(announced(page)).toHaveText(
    "Preferences saved. 3 schedule(s) now need attention.",
  )
  await expect(
    page.getByRole("region", { name: "Needs Attention" }).getByRole("heading"),
  ).toHaveText("Needs Attention (3)")
  // A time outside the new window is refused in the preview.
  const form = await openForm(page, v.four)
  await fill(form, weekday(5), "10:00")
  await form.getByRole("button", { name: "Check availability" }).click()
  await expect(
    form.getByRole("region", { name: "Availability preview" }),
  ).toContainText("outside your publishing windows")
  await form.getByRole("button", { name: "Close" }).click()
})

test("reconfirms a Needs Attention schedule only after explicit review", async ({
  page,
}) => {
  await page.goto("/schedule")
  await scheduleButton(page, "Needs Attention", v.one).click()
  const panel = detail(page)
  await expect(panel).toContainText("Tempo preferences changed")
  await expect(panel.getByRole("heading", { level: 2 })).toBeFocused()
  await panel.getByRole("button", { name: "Review and reconfirm" }).click()
  const current = panel.getByRole("region", { name: "Current approval" })
  await expect(current).toContainText("Current decision: approved")
  const form = current.getByRole("article", { name: /^Reconfirm / })
  await fill(form, weekday(0), "18:30")
  const trigger = form.getByRole("button", { name: /^Reconfirm…$/ })
  await expect(trigger).toBeDisabled()
  await form.getByRole("checkbox").check()
  await confirm(page, form, /^Reconfirm…$/, "Confirm reconfirmation")
  await expect(announced(page)).toContainText("reconfirmed for")
  await expect(scheduleButton(page, "Upcoming", v.one)).toBeVisible()
})

test("reschedules with history and handles a stale revision", async ({
  page,
  request,
}) => {
  // The server deliberately answers 409 here; browsers log every non-2xx fetch.
  allowConsoleError(page, /status of 409/)
  await page.goto("/schedule")
  await scheduleButton(page, "Upcoming", v.one).click()
  const panel = detail(page)
  await panel.getByRole("button", { name: "Reschedule", exact: true }).click()
  const form = panel.getByRole("article", { name: /^Reschedule / })
  await expect(form).toContainText("Currently")
  // Another tab changes the schedule first.
  const [s] = await schedulesOf(request, v.one)
  const other = await request.post(`/api/schedule/${s.id}/reschedule`, {
    data: {
      requestId: rid(),
      expectedRevision: s.revision,
      localDate: weekday(1),
      localTime: "19:00",
      timeZone: OWNER,
    },
  })
  expect(other.status()).toBe(200)
  await fill(form, weekday(2), "19:30")
  await confirm(page, form, /^Reschedule…$/, "Confirm reschedule")
  await expect(form.getByRole("alert")).toContainText(
    "changed since this page loaded",
  )
  await page.reload()
  await scheduleButton(page, "Upcoming", v.one).click()
  await detail(page)
    .getByRole("button", { name: "Reschedule", exact: true })
    .click()
  const fresh = detail(page).getByRole("article", { name: /^Reschedule / })
  await fill(fresh, weekday(2), "19:30")
  await confirm(page, fresh, /^Reschedule…$/, "Confirm reschedule")
  await expect(announced(page)).toContainText("rescheduled for")
  await scheduleButton(page, "Upcoming", v.one).click()
  const history = detail(page).getByRole("region", { name: "Schedule history" })
  await expect(history.getByRole("listitem")).toHaveCount(5) // created, invalidated, reconfirmed, rescheduled ×2
  await expect(history).toContainText("Rescheduled")
})

test("cancels only with a reason and keeps the history", async ({ page }) => {
  await page.goto("/schedule")
  await scheduleButton(page, "Needs Attention", v.three).click()
  const panel = detail(page)
  await panel.getByRole("button", { name: "Cancel schedule" }).click()
  const cancel = panel.getByRole("region", { name: "Cancel schedule" })
  await expect(
    cancel.getByRole("button", { name: "Cancel this schedule…" }),
  ).toBeDisabled()
  await cancel
    .getByLabel("Reason (required)")
    .fill("Owner changed the campaign plan")
  await cancel.getByRole("button", { name: "Cancel this schedule…" }).click()
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Confirm cancellation" })
    .click()
  await expect(announced(page)).toContainText(
    "cancelled. Its slot is free again.",
  )
  await expect(panel).toContainText("Cancelled schedules can't change")
  await expect(
    panel.getByRole("region", { name: "Schedule history" }),
  ).toContainText("Owner changed the campaign plan")
})

test("a withdrawn approval blocks the schedule and reconfirmation explains why", async ({
  page,
  request,
}) => {
  await decide(request, v.one.id, "withdrawn")
  await page.goto("/schedule")
  await scheduleButton(page, "Needs Attention", v.one).click()
  const panel = detail(page)
  await expect(panel).toContainText("A newer approval decision")
  await panel.getByRole("button", { name: "Review and reconfirm" }).click()
  await expect(
    panel.getByRole("region", { name: "Current approval" }),
  ).toContainText("Approval withdrawn")
  await expect(panel.getByRole("article", { name: /^Reconfirm / })).toHaveCount(
    0,
  )
  await decide(request, v.one.id, "approved")
})

test("an edit-and-revert keeps the schedule in Needs Attention", async ({
  page,
  request,
}) => {
  const [s] = await schedulesOf(request, v.two)
  const live = await (await request.get(`/api/approvals/${v.two.id}`)).json()
  const re = await request.post(`/api/schedule/${s.id}/reconfirm`, {
    data: {
      requestId: rid(),
      expectedRevision: s.revision,
      expectedDecisionId: live.decision.id,
      localDate: weekday(3),
      localTime: "18:30",
      timeZone: OWNER,
    },
  })
  expect(re.status(), await re.text()).toBe(200)
  const ticket = (
    await (await request.get(`/api/tickets/${v.two.ticketId}`)).json()
  ).ticket
  const original = ticket.products[0].description
  const patch = (description: string) =>
    request.patch(
      `/api/tickets/${v.two.ticketId}/products/${v.two.productId}`,
      { data: { description } },
    )
  expect((await patch(`${original} (temporary)`)).status()).toBe(200)
  expect((await patch(original)).status()).toBe(200)
  await page.goto("/schedule")
  await scheduleButton(page, "Needs Attention", v.two).click()
  await expect(detail(page)).toContainText(
    "The product's inputs or position changed.",
  )
  await expect(detail(page)).toContainText(
    "Reverting the edit doesn't reactivate this schedule",
  )
  // The video itself is eligible again; the schedule still isn't.
  const item = await findCandidate(page, v.two)
  await item.getByRole("button", { name: "Check eligibility" }).click()
  await expect(
    item.getByText("Eligible now (verified by the server)"),
  ).toBeVisible()
  expect((await schedulesOf(request, v.two))[0].invalidationReason).toBe(
    "product_inputs_changed",
  )
})

test("asks for an explicit UTC offset for an ambiguous DST time", async ({
  page,
}) => {
  await page.goto("/schedule")
  const form = await openForm(page, v.four)
  await fill(form, nextFallBack(), "01:30", "America/New_York")
  await form.getByRole("button", { name: "Check availability" }).click()
  const choice = form.getByRole("group", {
    name: "This time happens twice — choose one",
  })
  await expect(choice.getByRole("radio")).toHaveCount(2)
  await expect(form.getByRole("button", { name: /^Schedule…$/ })).toBeDisabled()
  await choice.getByRole("radio").nth(1).check()
  await expect(form.getByRole("button", { name: /^Schedule…$/ })).toBeEnabled()
  await form.getByRole("button", { name: "Close" }).click()
})

test("bulk scheduling reports partial success per video", async ({
  page,
  request,
}) => {
  await page.goto("/schedule")
  for (const video of [v.four, v.two]) {
    const item = await findCandidate(page, video)
    await item.getByRole("button", { name: "Check eligibility" }).click()
    await item.getByRole("checkbox", { name: /Add to bulk/ }).check()
  }
  const bulk = page.getByRole("region", { name: "Bulk scheduling" })
  await expect(bulk).toContainText("2 selected")
  await bulk.getByRole("button", { name: "Suggest slots" }).click()
  await bulk.getByRole("button", { name: "Schedule these…" }).click()
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Confirm bulk scheduling" })
    .click()
  const results = page.getByRole("region", { name: "Bulk results" })
  await expect(results.getByRole("heading")).toHaveText(
    "1 of 2 scheduled — the rest need attention",
  )
  await expect(results).toContainText("already has an active schedule")
  // Every outcome names its video, including the ones that succeeded.
  await expect(results.getByRole("listitem")).toHaveCount(2)
  await expect(
    results.getByRole("listitem").filter({ hasText: /: scheduled$/ }),
  ).toContainText("Acme SteelBoil Kettle")
  expect(await schedulesOf(request, v.four)).toHaveLength(1)
})

test("schedules persist across a server restart", async ({ page, request }) => {
  const before = (await (await request.get("/api/schedule")).json()).items.map(
    (s: { id: string; revision: number }) => [s.id, s.revision],
  )
  expect((await fetch(`${CONTROL}/restart`, { method: "POST" })).ok).toBe(true)
  const after = (await (await request.get("/api/schedule")).json()).items.map(
    (s: { id: string; revision: number }) => [s.id, s.revision],
  )
  expect(after).toEqual(before)
  await page.goto("/schedule")
  await expect(scheduleButton(page, "Upcoming", v.four)).toBeVisible()
})

test("offers no publishing action anywhere on the page", async ({ page }) => {
  await page.goto("/schedule")
  await expect(page.getByRole("button", { name: /publish/i })).toHaveCount(0)
  await expect(page.getByRole("link", { name: /publish/i })).toHaveCount(0)
  await expect(page.getByText(/^Published$/)).toHaveCount(0)
})

for (const width of [375, 360]) {
  test.describe(`${width} px`, () => {
    test.use({
      viewport: { width, height: 800 },
      isMobile: true,
      hasTouch: true,
    })
    test(`agenda by default, no overflow, keyboard opens details (${width} px, dark, reduced motion)`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" })
      await page.goto("/schedule")
      await expect(
        page.getByRole("button", { name: "Agenda", exact: true }),
      ).toHaveAttribute("aria-pressed", "true")
      await expect(page.getByRole("table")).toHaveCount(0)
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
      const item = scheduleButton(page, "Upcoming", v.four)
      await item.focus()
      await page.keyboard.press("Enter")
      await expect(
        detail(page).getByRole("heading", { level: 2 }),
      ).toBeFocused()
      await detail(page)
        .getByRole("button", { name: "Cancel schedule" })
        .click()
      await detail(page).getByLabel("Reason (required)").fill("Keyboard check")
      await detail(page)
        .getByRole("button", { name: "Cancel this schedule…" })
        .press("Enter")
      const dialog = page.getByRole("alertdialog")
      await expect(dialog).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(dialog).toHaveCount(0)
      await expect(
        detail(page).getByRole("button", { name: "Cancel this schedule…" }),
      ).toBeFocused()
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
    })
  })
}

/** The element's box lies inside the viewport horizontally. */
async function inViewport(page: Page, locator: ReturnType<Page["locator"]>) {
  const box = await locator.boundingBox()
  const width = page.viewportSize()!.width
  expect(box, "element is rendered").not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(width + 0.5)
}

const TABLETS = [
  { width: 768, height: 1024, scheme: "dark" },
  { width: 820, height: 1180, scheme: "light" },
  { width: 1024, height: 768, scheme: "dark" },
] as const

for (const tablet of TABLETS) {
  test.describe(`tablet ${tablet.width}×${tablet.height}`, () => {
    test.use({
      viewport: { width: tablet.width, height: tablet.height },
      hasTouch: true,
    })
    test(`calendar, agenda, details, dialogs, candidates, bulk and preferences fit (${tablet.scheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: tablet.scheme })
      await page.goto("/schedule")
      const overflow = async () =>
        expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)

      // Calendar is the default view at tablet widths, and fits.
      await expect(
        page.getByRole("button", { name: "Calendar", exact: true }),
      ).toHaveAttribute("aria-pressed", "true")
      const table = page.getByRole("table")
      await expect(table).toBeVisible()
      await inViewport(page, table)
      await overflow()

      // Agenda by keyboard, then back to the calendar.
      await page.getByRole("button", { name: "Agenda", exact: true }).focus()
      await page.keyboard.press("Enter")
      await expect(table).toHaveCount(0)
      await expect(page.getByRole("list", { name: "Agenda" })).toBeVisible()
      await overflow()
      await page.keyboard.press("Shift+Tab")
      await page.keyboard.press("Enter")
      await expect(table).toBeVisible()

      // Schedule details open from the keyboard and fit.
      const item = scheduleButton(page, "Upcoming", v.four)
      await item.focus()
      await page.keyboard.press("Enter")
      await expect(
        detail(page).getByRole("heading", { level: 2 }),
      ).toBeFocused()
      await inViewport(page, detail(page))
      await expect(
        detail(page).getByRole("region", { name: "Schedule history" }),
      ).toBeVisible()
      await overflow()

      // The cancel confirmation fits, and Escape returns focus to its trigger.
      await detail(page)
        .getByRole("button", { name: "Cancel schedule" })
        .click()
      await detail(page).getByLabel("Reason (required)").fill("Tablet check")
      await detail(page)
        .getByRole("button", { name: "Cancel this schedule…" })
        .press("Enter")
      const dialog = page.getByRole("alertdialog")
      await expect(dialog).toBeVisible()
      await inViewport(page, dialog)
      await page.keyboard.press("Escape")
      await expect(dialog).toHaveCount(0)
      await expect(
        detail(page).getByRole("button", { name: "Cancel this schedule…" }),
      ).toBeFocused()
      await detail(page).getByRole("button", { name: "Close details" }).click()

      // An approved video's form and availability preview fit.
      const form = await openForm(page, v.three)
      await fill(form, weekday(30), "19:00")
      await form.getByRole("button", { name: "Check availability" }).click()
      await expect(
        form.getByRole("region", { name: "Availability preview" }),
      ).toBeVisible()
      await inViewport(page, form)
      await overflow()
      await form.getByRole("button", { name: "Close" }).click()

      // Bulk selection fits (nothing is submitted).
      for (const video of [v.three, v.two]) {
        const row = await findCandidate(page, video)
        const add = row.getByRole("checkbox", { name: /Add to bulk/ })
        if (!(await add.isVisible()))
          await row.getByRole("button", { name: "Check eligibility" }).click()
        await add.check()
      }
      const bulk = page.getByRole("region", { name: "Bulk scheduling" })
      await expect(bulk).toContainText("2 selected")
      await inViewport(page, bulk)
      await overflow()

      // The preferences editor fits; hiding it changes nothing.
      await page.getByRole("button", { name: "Edit preferences" }).click()
      const prefs = page.getByRole("region", {
        name: "Scheduling preferences",
      })
      await expect(prefs).toBeVisible()
      await inViewport(page, prefs)
      await overflow()
      await page.getByRole("button", { name: "Hide preferences" }).click()
      await expect(prefs).toHaveCount(0)
    })
  })
}
