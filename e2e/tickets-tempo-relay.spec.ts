import { createHash } from "node:crypto"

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
 * Relay (DV-007B1) on the database E2E server, which runs Relay demo mode
 * on its scratch database and temporary media. One real approved and
 * scheduled video; mock channels only. Every social-platform domain is
 * blocked, and any request that leaves 127.0.0.1 fails the test.
 */

test.describe.configure({ mode: "serial", timeout: 300_000 })
const rid = () => crypto.randomUUID()
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex")
const SOCIAL =
  /(^|\.)(tiktok|tiktokv|youtube|youtu|googleapis|googlevideo|ytimg|instagram|cdninstagram|facebook|fbcdn)\.(com|be|net)$/i
const checklist = Object.fromEntries(
  Object.keys(CHECKLIST).map((k) => [k, true]),
)

type Video = {
  ticketId: string
  productId: string
  id: string
  ref: string
  scheduleId: string
}
const blank = (): Video => ({
  ticketId: "",
  productId: "",
  id: "",
  ref: "",
  scheduleId: "",
})
const video = blank() // TikTok (B1 flow)
const yt = blank() // YouTube Shorts (B2 confirmation, failure and retry)
const ig = blank() // Instagram Reels (B2 Needs Attention)
const blocked: string[] = []

async function guardNetwork(page: Page) {
  await page.route(
    (url) =>
      SOCIAL.test(url.hostname) ||
      !["127.0.0.1", "localhost"].includes(url.hostname),
    (route) => {
      blocked.push(route.request().url())
      return route.abort()
    },
  )
}

async function approvedVideo(
  request: APIRequestContext,
  target: Video,
  platform: string,
) {
  const t = await seeded(
    request,
    `Relay E2E ${platform}`,
    3,
    "owned",
    true,
    platform,
  )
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
    .deliverables[0].id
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
  const live = await (await request.get(`/api/approvals/${id}`)).json()
  const decision = await request.post(`/api/approvals/${id}/decisions`, {
    data: {
      requestId: rid(),
      expectedDecisionId: live.decision?.id ?? null,
      reviewId: live.review.id,
      kind: "approved",
      notes: "",
      reason: "",
      checklist,
      revision: null,
    },
  })
  expect(decision.status(), await decision.text()).toBe(200)
  const ticket = (await (await request.get(`/api/tickets/${t.id}`)).json())
    .ticket
  Object.assign(target, {
    ticketId: t.id,
    productId: t.productId,
    id,
    ref: formatTicketNumber(ticket.number),
  })
}

async function scheduleIt(
  request: APIRequestContext,
  video: Video,
  platform: string,
) {
  let { settings } = await (
    await request.get("/api/schedule/preferences")
  ).json()
  if (!settings) {
    const saved = await request.put("/api/schedule/preferences", {
      data: {
        expectedVersion: null,
        ownerTimeZone: "Asia/Manila",
        dailyLimit: 3,
      },
    })
    expect(saved.status(), await saved.text()).toBe(200)
    settings = (await saved.json()).settings
  }
  const preview = await (
    await request.post("/api/schedule/preview", {
      data: {
        deliverableId: video.id,
        ticketId: video.ticketId,
        productId: video.productId,
        count: 1,
      },
    })
  ).json()
  const slot = preview.suggestions[0]
  const live = await (await request.get(`/api/approvals/${video.id}`)).json()
  const created = await request.post("/api/schedule", {
    data: {
      requestId: rid(),
      ticketId: video.ticketId,
      productId: video.productId,
      deliverableId: video.id,
      expectedDecisionId: live.decision.id,
      platform,
      priority: "normal",
      localDate: slot.quotaDate,
      localTime: slot.ownerLocalTime,
      timeZone: settings.ownerTimeZone,
    },
  })
  expect(created.status(), await created.text()).toBe(201)
  video.scheduleId = (await created.json()).schedule.id
}

const pkg = (page: Page) =>
  page
    .locator("article")
    .filter({ has: page.getByRole("button", { name: "Close package" }) })

test("prepares three real approved, scheduled videos", async ({ request }) => {
  for (const [v, platform] of [
    [video, "tiktok"],
    [yt, "youtube_shorts"],
    [ig, "instagram_reels"],
  ] as const) {
    await approvedVideo(request, v, platform)
    await scheduleIt(request, v, platform)
  }
})

/** Saves the template post text and prepares a package through the API. */
async function prepareViaApi(
  request: APIRequestContext,
  v: Video,
  platform: string,
) {
  const c = await (
    await request.get(`/api/relay/candidates/${v.scheduleId}`)
  ).json()
  const saved = await request.post("/api/relay/post-texts", {
    data: { requestId: rid(), deliverableId: v.id, platform, body: c.template },
  })
  expect(saved.status(), await saved.text()).toBe(200)
  const prepared = await request.post("/api/relay/publications", {
    data: {
      requestId: rid(),
      scheduleId: v.scheduleId,
      expectedScheduleRevision: c.schedule.revision,
      postTextId: (await saved.json()).postText.id,
      channelId: c.channel.id,
    },
  })
  expect(prepared.status(), await prepared.text()).toBe(200)
  return (await prepared.json()).publication as { id: string; revision: number }
}

test("shows three mock channels, prepares, previews, exports and simulates — never publishes", async ({
  page,
  request,
}) => {
  await guardNetwork(page)
  await page.goto("/relay")
  await expect(
    page.getByRole("heading", { level: 1, name: "Relay Publishing" }),
  ).toBeVisible()
  await expect(page.getByText("Isolated demo environment.")).toBeVisible()
  const channels = page.getByRole("region", { name: "Demo channels" })
  await expect(channels.getByRole("listitem")).toHaveCount(3)
  await expect(channels.getByText("MOCK ACCOUNT — NOT CONNECTED")).toHaveCount(
    3,
  )
  for (const name of [
    "TikTok — Demo Channel",
    "YouTube Shorts — Demo Channel",
    "Instagram Reels — Demo Channel",
  ])
    await expect(channels.getByText(name)).toBeVisible()

  // Choose the schedule (early preparation: it is days ahead).
  await page
    .getByRole("region", { name: /Ready to prepare/ })
    .getByRole("button")
    .filter({ hasText: video.ref })
    .click()
  const prep = page.locator("article").filter({ hasText: "Prepare " })
  const text = prep.getByLabel("Post text for TikTok")
  await expect(text).toHaveValue(/#ad — I may earn a commission/)
  // Removing the disclosure is refused before anything is saved.
  const template = await text.inputValue()
  await text.fill("Discover the kettle.")
  await expect(prep.getByText(/Add a clear affiliate disclosure/)).toBeVisible()
  await expect(
    prep.getByRole("button", { name: "Save post text" }),
  ).toBeDisabled()
  await text.fill(`${template}\n\nAvailable now.`)
  await prep.getByRole("button", { name: "Save post text" }).click()
  await expect(prep.getByText("Saved as version 1.")).toBeVisible()

  await prep.getByRole("button", { name: "Prepare package…" }).click()
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Prepare package" })
    .click()

  const card = pkg(page)
  await expect(
    card.getByText("Package prepared", { exact: true }),
  ).toBeVisible()
  await expect(card.getByText("DEMO", { exact: true })).toBeVisible()
  await expect(card.getByRole("heading", { level: 2 })).toBeFocused()
  await expect(card.getByLabel("Package video preview")).toBeVisible()
  await expect(
    card.getByText("All package files match the manifest."),
  ).toBeVisible()
  await expect(card.getByText(/Available now\./)).toBeVisible()
  await expect(card.getByText(/Links in|Put the link where/)).toBeVisible()

  await card.getByRole("button", { name: "Export package" }).click()
  await expect(
    card.getByText("Exported — Not Published", { exact: true }),
  ).toBeVisible()
  const links = card
    .getByRole("region", { name: "Package files" })
    .getByRole("link")
  await expect(links).toHaveCount(4)
  const id = (await card
    .getByRole("link", { name: "manifest.json" })
    .getAttribute("href"))!.split("/")[4]
  const file = async (name: string) =>
    Buffer.from(
      await (
        await request.get(
          `/api/relay/publications/${id}/files/${name}?download=1`,
        )
      ).body(),
    )
  const manifestBytes = await file("manifest.json")
  const manifest = JSON.parse(manifestBytes.toString("utf8"))
  expect((await file("manifest.sha256")).toString()).toBe(
    `${sha(manifestBytes)}  manifest.json\n`,
  )
  for (const entry of manifest.files)
    expect(sha(await file(entry.name))).toBe(entry.sha256)
  expect(manifest).toMatchObject({
    demo: true,
    platform: "tiktok",
    channel: { connectionMode: "mock" },
  })
  expect(manifest.deliverable.sha256).toBe(manifest.files[0].sha256)
  expect(
    (
      await request.get(`/api/relay/publications/${id}/files/..%2F..%2Fsecret`)
    ).status(),
  ).toBe(404)

  await card.getByRole("button", { name: "Review and simulate…" }).click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText("No social network is contacted")
  await dialog
    .getByRole("checkbox", { name: /I completed the simulated posting step/ })
    .check()
  await dialog.getByRole("button", { name: "Record simulated outcome" }).click()
  await expect(
    card
      .getByRole("status")
      .getByText("SIMULATED — NOT ACTUALLY PUBLISHED", { exact: true }),
  ).toBeVisible()
  await expect(card.getByText(/DEMO-SIM-[0-9a-f-]{36}/).first()).toBeVisible()
  await expect(page.getByText(/^Published$/)).toHaveCount(0)
  await expect(
    page.locator(
      'a[href*="tiktok.com"], a[href*="youtube.com"], a[href*="instagram.com"]',
    ),
  ).toHaveCount(0)
  const history = card.getByRole("region", { name: "Package history" })
  await expect(history.getByRole("listitem")).toHaveCount(3)
  await expect(history).toContainText("Package prepared and verified")
  await expect(history).toContainText(
    "Exported (downloaded locally) — not published",
  )
  await expect(history).toContainText("SIMULATED — NOT ACTUALLY PUBLISHED")

  // A second simulation is refused.
  const detail = await (
    await request.get(`/api/relay/publications/${id}`)
  ).json()
  const again = await request.post(`/api/relay/publications/${id}/simulate`, {
    data: {
      requestId: rid(),
      expectedRevision: detail.publication.revision,
      confirmed: true,
    },
  })
  expect(again.status()).toBe(409)
  expect((await again.json()).error).toBe("already-simulated")
  expect(blocked).toEqual([])
})

test("B2: reviews, refuses an unconfirmed simulation, survives a failed and an interrupted attempt, and records one completion", async ({
  page,
  request,
}) => {
  await guardNetwork(page)
  allowConsoleError(page, /status of 502|ERR_FAILED|Failed to load resource/)
  const prepared = await prepareViaApi(request, yt, "youtube_shorts")
  await page.goto("/relay")
  await page
    .getByRole("region", { name: "Packages prepared" })
    .getByRole("button")
    .filter({ hasText: "YouTube Shorts — Demo Channel" })
    .click()
  const card = pkg(page)
  await card.getByRole("button", { name: "Export package" }).click()
  await expect(
    card.getByText("Exported — Not Published", { exact: true }),
  ).toBeVisible()

  // The review shows what the server re-checks; recording needs the explicit tick.
  await card.getByRole("button", { name: "Review and simulate…" }).click()
  let dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText("YouTube Shorts — Demo Channel")
  await expect(dialog).toContainText("MOCK ACCOUNT — NOT CONNECTED")
  await expect(dialog).toContainText("Current human approval — eligible")
  await expect(dialog).toContainText("Verified: all files match the manifest")
  await expect(dialog).toContainText("#ad — I may earn a commission")
  await expect(dialog).toContainText("https://")
  const record = dialog.getByRole("button", {
    name: "Record simulated outcome",
  })
  await expect(record).toBeDisabled()
  await dialog
    .getByLabel("Demo notes (optional)")
    .fill("see https://youtube.com/shorts/x")
  await dialog
    .getByRole("checkbox", { name: /I completed the simulated posting step/ })
    .check()
  await expect(dialog.getByText(/can't contain links/)).toBeVisible()
  await expect(record).toBeDisabled()
  await dialog.getByLabel("Demo notes (optional)").fill("")

  // 1. A demo failure: clear feedback, nothing recorded, still exported.
  await dialog
    .getByRole("checkbox", { name: /make this simulated posting attempt fail/ })
    .check()
  await record.click()
  await expect(
    card.getByRole("alert").filter({ hasText: "Simulated posting failed" }),
  ).toBeVisible()
  await expect(
    card.getByText("Exported — Not Published", { exact: true }),
  ).toBeVisible()
  await expect(
    card.getByRole("region", { name: "Package history" }).getByRole("listitem"),
  ).toHaveCount(2)

  // 2. An interrupted attempt: the server records it, the response is lost.
  let cut = true
  await page.route(
    `**/api/relay/publications/${prepared.id}/simulate`,
    async (route) => {
      if (!cut) return route.continue()
      cut = false
      await route.fetch()
      await route.abort()
    },
  )
  await card.getByRole("button", { name: "Review and simulate…" }).click()
  dialog = page.getByRole("alertdialog")
  await dialog
    .getByRole("checkbox", { name: /I completed the simulated posting step/ })
    .check()
  await dialog.getByRole("button", { name: "Record simulated outcome" }).click()
  await expect(card.getByText(/may or may not have been saved/)).toBeVisible()

  // 3. The panel reloads from the server: the interrupted attempt was saved
  //    once, so it shows the single completion and offers no second one.
  //    (Replaying the same request ID is covered by the PostgreSQL test.)
  await expect(
    card.getByRole("button", { name: "Review and simulate…" }),
  ).toHaveCount(0)
  await expect(
    card
      .getByRole("status")
      .getByText("SIMULATED — NOT ACTUALLY PUBLISHED", { exact: true }),
  ).toBeVisible()
  await expect(
    card.getByText(
      /YouTube Shorts — Demo Channel \(MOCK ACCOUNT — NOT CONNECTED\)/,
    ),
  ).toBeVisible()
  const history = card.getByRole("region", { name: "Package history" })
  await expect(history.getByRole("listitem")).toHaveCount(3)
  const detail = await (
    await request.get(`/api/relay/publications/${prepared.id}`)
  ).json()
  expect(
    detail.history.filter((e: { kind: string }) => e.kind === "simulated"),
  ).toHaveLength(1)
  expect(detail.publication.status).toBe("simulated")
  // The completed schedule leaves Ready to prepare.
  await page.reload()
  await expect(
    page.getByRole("region", { name: /Ready to prepare/ }),
  ).not.toContainText(yt.ref)
  expect(blocked).toEqual([])
})

test("B2: a withdrawn approval moves the package to Needs Attention and blocks simulation", async ({
  page,
  request,
}) => {
  await guardNetwork(page)
  const prepared = await prepareViaApi(request, ig, "instagram_reels")
  const exported = await request.post(
    `/api/relay/publications/${prepared.id}/export`,
    {
      data: { requestId: rid(), expectedRevision: prepared.revision },
    },
  )
  expect(exported.status()).toBe(200)
  const live = await (await request.get(`/api/approvals/${ig.id}`)).json()
  const withdrawn = await request.post(`/api/approvals/${ig.id}/decisions`, {
    data: {
      requestId: rid(),
      expectedDecisionId: live.decision.id,
      reviewId: live.decision.review_id,
      kind: "withdrawn",
      notes: "",
      reason: "Relay E2E",
      checklist: null,
      revision: null,
    },
  })
  expect(withdrawn.status(), await withdrawn.text()).toBe(200)
  await page.goto("/relay")
  await expect(page.getByLabel(/^Needs Attention: [1-9]/)).toBeVisible()
  const queue = page.getByRole("region", { name: "Needs Attention" })
  const item = queue
    .getByRole("button")
    .filter({ hasText: "Instagram Reels — Demo Channel" })
  await expect(item).toContainText("The schedule was invalidated")
  await item.click()
  const card = pkg(page)
  await expect(card.getByRole("alert")).toContainText("Needs Attention")
  await expect(
    card.getByRole("button", { name: "Review and simulate…" }),
  ).toHaveCount(0)
  await expect(card.getByRole("region", { name: "Package files" })).toHaveCount(
    0,
  )
  const attempt = await request.post(
    `/api/relay/publications/${prepared.id}/simulate`,
    {
      data: {
        requestId: rid(),
        expectedRevision: prepared.revision + 2,
        confirmed: true,
      },
    },
  )
  expect(attempt.status()).toBe(409)
  await expect(
    page.getByRole("region", { name: "Recent activity" }),
  ).toContainText("Needs Attention")
  expect(blocked).toEqual([])
})

for (const viewport of [
  { width: 375, height: 800 },
  { width: 768, height: 1024 },
]) {
  test.describe(`${viewport.width} px`, () => {
    test.use({ viewport })
    test(`Relay fits and works by keyboard (${viewport.width} px)`, async ({
      page,
    }) => {
      await guardNetwork(page)
      await page.emulateMedia({ colorScheme: "dark" })
      await page.goto("/relay")
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
      const item = page
        .getByRole("region", { name: "Simulated" })
        .getByRole("button")
        .first()
      await item.focus()
      await page.keyboard.press("Enter")
      await expect(pkg(page).getByRole("heading", { level: 2 })).toBeFocused()
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
      expect(blocked).toEqual([])
    })
  })
}
