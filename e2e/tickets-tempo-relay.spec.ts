import { createHash } from "node:crypto"

import type { APIRequestContext, Page } from "@playwright/test"

import { CHECKLIST } from "../src/lib/approvals/policy"
import { formatTicketNumber } from "../src/lib/tickets/types"
import { expect, noHorizontalOverflow, test } from "./fixtures"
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

const video = { ticketId: "", productId: "", id: "", ref: "", scheduleId: "" }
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

async function approvedTikTok(request: APIRequestContext) {
  const t = await seeded(
    request,
    "Relay E2E kettle",
    3,
    "owned",
    true,
    "tiktok",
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
  Object.assign(video, {
    ticketId: t.id,
    productId: t.productId,
    id,
    ref: formatTicketNumber(ticket.number),
  })
}

async function scheduleIt(request: APIRequestContext) {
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
      platform: "tiktok",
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

test("prepares one real approved, scheduled TikTok video", async ({
  request,
}) => {
  await approvedTikTok(request)
  await scheduleIt(request)
})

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

  await card.getByRole("button", { name: "Simulate publishing…" }).click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText("No social network is contacted")
  await dialog.getByRole("button", { name: "Run simulation" }).click()
  await expect(
    card.getByText(/Simulated — Not Actually Published\. Reference DEMO-SIM-/),
  ).toBeVisible()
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
  await expect(history).toContainText("Simulated — Not Actually Published")

  // A second simulation is refused.
  const detail = await (
    await request.get(`/api/relay/publications/${id}`)
  ).json()
  const again = await request.post(`/api/relay/publications/${id}/simulate`, {
    data: { requestId: rid(), expectedRevision: detail.publication.revision },
  })
  expect(again.status()).toBe(409)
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
        .getByRole("region", { name: /Packages and history/ })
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
