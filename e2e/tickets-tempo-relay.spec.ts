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
  const history = card.getByRole("region", { name: "Package timeline" })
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

  // 1. A demo failure: clear feedback, the failed attempt is logged in the
  //    timeline, and the package is still exported (retry stays allowed).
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
  const timeline = card.getByRole("region", { name: "Package timeline" })
  await expect(timeline.getByRole("listitem")).toHaveCount(3)
  await expect(timeline.getByRole("listitem").first()).toContainText(
    "Simulated posting FAILED",
  )
  await expect(timeline.getByRole("listitem").first()).toContainText(
    "The simulated posting step failed (demo failure).",
  )
  await expect(timeline.getByRole("listitem").first()).toContainText("request ")
  // Package-detail times are in the owner's zone (Tempo's), not UTC.
  await expect(timeline.getByRole("listitem").first()).toContainText(
    /\w{3}, \w{3} \d+, \d{4}, \d\d:\d\d \(Asia\/Manila\)/,
  )
  await expect(timeline).not.toContainText("UTC")
  // The failure is also in the dashboard's Recent activity, same zone.
  const activity = page.getByRole("region", { name: "Recent activity" })
  await expect(activity).toContainText("Simulated posting FAILED")
  await expect(activity).toContainText("(Asia/Manila)")
  await expect(activity).not.toContainText("UTC")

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
  // The retry succeeded: prepared, exported, the failed attempt, simulated.
  const history = card.getByRole("region", { name: "Package timeline" })
  await expect(history.getByRole("listitem")).toHaveCount(4)
  await expect(history.getByRole("listitem").first()).toContainText(
    "SIMULATED — NOT ACTUALLY PUBLISHED",
  )
  await expect(history).toContainText("Simulated posting FAILED")
  const detail = await (
    await request.get(`/api/relay/publications/${prepared.id}`)
  ).json()
  expect(
    detail.history.filter((e: { kind: string }) => e.kind === "simulated"),
  ).toHaveLength(1)
  expect(detail.publication.status).toBe("simulated")
  expect(
    detail.timeline.filter(
      (t: { kind: string }) => t.kind === "simulation_failed",
    ),
  ).toHaveLength(1)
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

const CONTROL = "http://127.0.0.1:3212"
const TIKTOK = "TikTok — Demo Channel"
const RETRACTED_SIMULATED =
  "SIMULATED POST RETRACTED — NOTHING WAS EVER PUBLISHED"

test("B3: retracting needs a reason and a confirmation, ends the package, and refuses downloads", async ({
  page,
  request,
}) => {
  await guardNetwork(page)
  await page.goto("/relay")
  await page
    .getByRole("region", { name: "Simulated" })
    .getByRole("button")
    .filter({ hasText: TIKTOK })
    .click()
  const card = pkg(page)
  await expect(
    card.getByRole("region", { name: "Package files" }),
  ).toBeVisible()
  const id = (await card
    .getByRole("link", { name: "manifest.json" })
    .getAttribute("href"))!.split("/")[4]
  expect(
    (
      await request.get(`/api/relay/publications/${id}/files/video.mp4`)
    ).status(),
  ).toBe(200)

  await card.getByRole("button", { name: "Retract package…" }).click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText("Retracting is final")
  await expect(dialog).toContainText(RETRACTED_SIMULATED)
  await expect(dialog).toContainText("Your Tempo schedule is not changed")
  const go = dialog.getByRole("button", {
    name: "Retract package",
    exact: true,
  })
  await expect(go).toBeDisabled()
  // A reason alone is not enough; neither is the tick alone.
  const reason = dialog.getByLabel("Why are you retracting it?")
  await reason.fill("Posted to the wrong demo channel.")
  await expect(go).toBeDisabled()
  await dialog
    .getByRole("checkbox", { name: /I understand this is final/ })
    .check()
  await expect(go).toBeEnabled()
  // Links are refused, an empty reason is refused.
  await reason.fill("see https://tiktok.com/@x/video/1")
  await expect(dialog.getByText(/can't contain links/)).toBeVisible()
  await expect(go).toBeDisabled()
  await reason.fill("")
  await expect(go).toBeDisabled()
  await reason.fill("Posted to the wrong demo channel.")
  await expect(go).toBeEnabled()
  await go.click()

  // The final label, the reason, and no way back.
  await expect(
    card.getByRole("status").getByText(RETRACTED_SIMULATED, { exact: true }),
  ).toBeVisible()
  await expect(card).toContainText("Reason: Posted to the wrong demo channel.")
  await expect(card.getByRole("region", { name: "Package files" })).toHaveCount(
    0,
  )
  for (const name of [
    "Retract package…",
    "Review and simulate…",
    "Export package",
    "Check integrity",
  ])
    await expect(card.getByRole("button", { name })).toHaveCount(0)
  await expect(card.getByLabel("Package video preview")).toHaveCount(0)
  const timeline = card.getByRole("region", { name: "Package timeline" })
  await expect(timeline.getByRole("listitem").first()).toContainText(
    RETRACTED_SIMULATED,
  )
  await expect(timeline.getByRole("listitem").first()).toContainText(
    "Posted to the wrong demo channel.",
  )
  // Nothing says it was published.
  await expect(page.getByText(/^Published$/)).toHaveCount(0)

  // Downloads are refused (the files may still be on disk).
  for (const name of [
    "video.mp4",
    "post.txt",
    "manifest.json",
    "manifest.sha256",
  ]) {
    const response = await request.get(
      `/api/relay/publications/${id}/files/${name}?download=1`,
    )
    expect(response.status(), name).toBe(409)
    expect((await response.json()).error).toBe("package-retracted")
  }
  // A second retraction, an export and a simulation are refused.
  const detail = await (
    await request.get(`/api/relay/publications/${id}`)
  ).json()
  expect(detail.publication.status).toBe("retracted")
  for (const op of ["retract", "export", "simulate"]) {
    const refused = await request.post(`/api/relay/publications/${id}/${op}`, {
      data: {
        requestId: rid(),
        expectedRevision: detail.publication.revision,
        ...(op === "retract" ? { confirmed: true, reason: "again" } : {}),
        ...(op === "simulate" ? { confirmed: true } : {}),
      },
    })
    expect(refused.status(), op).toBe(409)
  }
  // The Retracted queue, the counter and Recent activity show it.
  await page.reload()
  await expect(page.getByLabel(/^Retracted: 1$/)).toBeVisible()
  await expect(
    page
      .getByRole("region", { name: "Retracted" })
      .getByRole("button")
      .filter({ hasText: TIKTOK }),
  ).toContainText(RETRACTED_SIMULATED)
  await expect(
    page.getByRole("region", { name: "Recent activity" }),
  ).toContainText(RETRACTED_SIMULATED)
  // The Tempo schedule is untouched: still active, not completed or cancelled.
  const schedule = await (
    await request.get(`/api/schedule/${video.scheduleId}`)
  ).json()
  expect(["active", "scheduled"]).toContain(
    schedule.schedule.status ?? schedule.schedule.state,
  )
  expect(blocked).toEqual([])
})

test("B3: a package whose files are gone can be rebuilt, byte for byte", async ({
  page,
  request,
}) => {
  await guardNetwork(page)
  await page.goto("/relay")
  await page
    .getByRole("region", { name: "Simulated" })
    .getByRole("button")
    .filter({ hasText: "YouTube Shorts — Demo Channel" })
    .click()
  const card = pkg(page)
  const id = (await card
    .getByRole("link", { name: "manifest.json" })
    .getAttribute("href"))!.split("/")[4]
  const read = async (name: string) =>
    sha(
      Buffer.from(
        await (
          await request.get(
            `/api/relay/publications/${id}/files/${name}?download=1`,
          )
        ).body(),
      ),
    )
  const before = {
    video: await read("video.mp4"),
    post: await read("post.txt"),
    manifest: await read("manifest.json"),
    checksum: await read("manifest.sha256"),
  }
  // Intact: nothing to rebuild, no button.
  await expect(
    card.getByRole("button", { name: "Rebuild package" }),
  ).toHaveCount(0)

  // Lose the files (as after restoring a backup).
  const gone = await fetch(`${CONTROL}/relay/package/delete/${id}`, {
    method: "POST",
  })
  expect(gone.status).toBe(200)
  await page.reload()
  await page
    .getByRole("region", { name: "Simulated" })
    .getByRole("button")
    .filter({ hasText: "YouTube Shorts — Demo Channel" })
    .click()
  await expect(card).toContainText(
    "This package's files are missing from disk.",
  )
  await expect(card).toContainText("reproduce the original bytes exactly")
  await expect(card.getByRole("region", { name: "Package files" })).toHaveCount(
    0,
  )
  expect(
    (
      await request.get(`/api/relay/publications/${id}/files/video.mp4`)
    ).status(),
  ).toBe(409)
  await expect(
    page.getByRole("region", { name: "Relay summary" }),
  ).toBeVisible()

  await card.getByRole("button", { name: "Rebuild package" }).click()
  await expect(
    card.getByRole("button", { name: "Rebuild package" }),
  ).toHaveCount(0)
  await expect(
    card.getByRole("region", { name: "Package files" }).getByRole("link"),
  ).toHaveCount(4)
  await expect(card).toContainText("All package files match the manifest.")
  // Status unchanged, a rebuild entry on top of the timeline.
  await expect(
    card.getByRole("status").getByText("SIMULATED — NOT ACTUALLY PUBLISHED", {
      exact: true,
    }),
  ).toBeVisible()
  const timeline = card.getByRole("region", { name: "Package timeline" })
  await expect(timeline.getByRole("listitem").first()).toContainText(
    "Package files rebuilt — byte-identical to the original",
  )
  // Byte for byte.
  expect({
    video: await read("video.mp4"),
    post: await read("post.txt"),
    manifest: await read("manifest.json"),
    checksum: await read("manifest.sha256"),
  }).toEqual(before)
  const detail = await (
    await request.get(`/api/relay/publications/${id}`)
  ).json()
  expect(detail.publication.status).toBe("simulated")
  expect(detail.filesState).toBe("intact")
  expect(blocked).toEqual([])
})

test("B3: history lists every package with filters, search and per-package timelines", async ({
  page,
  request,
}) => {
  await guardNetwork(page)
  await page.goto("/relay")
  await page.getByRole("link", { name: "Open publication history" }).click()
  await expect(page).toHaveURL(/\/relay\/history$/)
  await expect(
    page.getByRole("heading", { level: 1, name: "Relay publication history" }),
  ).toBeVisible()
  const list = page.getByRole("region", { name: "Packages" })
  const rows = list
    .getByRole("listitem")
    .filter({ has: page.getByRole("button") })
  await expect(rows).toHaveCount(3)
  const filter = page.getByRole("form", { name: "Filter publication history" })
  const apply = async () =>
    filter.getByRole("button", { name: "Apply filters" }).click()

  // Status.
  await filter.getByLabel("Status").selectOption("retracted")
  await apply()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText(RETRACTED_SIMULATED)
  // The filters live in the URL: reload and a bookmark keep them, Back
  // undoes them, Clear filters resets the URL.
  await expect(page).toHaveURL(/\/relay\/history\?status=retracted$/)
  await page.reload()
  await expect(filter.getByLabel("Status")).toHaveValue("retracted")
  await expect(rows).toHaveCount(1)
  await page.goto("/relay/history?platform=tiktok&search=" + yt.ref)
  await expect(filter.getByLabel("Platform")).toHaveValue("tiktok")
  await expect(filter.getByLabel("Ticket number or product")).toHaveValue(
    yt.ref,
  )
  await expect(list.getByText("No packages match these filters.")).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/relay\/history\?status=retracted$/)
  await expect(filter.getByLabel("Status")).toHaveValue("retracted")
  await expect(rows).toHaveCount(1)
  await filter.getByRole("button", { name: "Clear filters" }).click()
  await expect(page).toHaveURL(/\/relay\/history$/)
  await expect(filter.getByLabel("Status")).toHaveValue("")
  await expect(rows).toHaveCount(3)
  await filter.getByLabel("Status").selectOption("retracted")
  await apply()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("TikTok")
  await filter.getByLabel("Status").selectOption("needs_attention")
  await apply()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("Instagram Reels")
  // Channel and platform.
  await filter.getByLabel("Status").selectOption("")
  await filter.getByLabel("Channel").selectOption("demo-youtube-shorts")
  await apply()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("YouTube Shorts")
  await filter.getByLabel("Channel").selectOption("")
  await filter.getByLabel("Platform").selectOption("tiktok")
  await apply()
  await expect(rows).toHaveCount(1)
  await filter.getByLabel("Channel").selectOption("demo-instagram-reels")
  await apply()
  await expect(list.getByText("No packages match these filters.")).toBeVisible()
  // Date range (UTC): today finds all, a distant range finds none.
  await filter.getByLabel("Channel").selectOption("")
  await filter.getByLabel("Platform").selectOption("")
  const today = new Date().toISOString().slice(0, 10)
  await filter.getByLabel("Prepared from").fill(today)
  await filter.getByLabel("Prepared until").fill(today)
  await apply()
  await expect(rows).toHaveCount(3)
  await filter.getByLabel("Prepared from").fill("2999-01-01")
  await filter.getByLabel("Prepared until").fill("")
  await apply()
  await expect(list.getByText("No packages match these filters.")).toBeVisible()
  await filter.getByRole("button", { name: "Clear filters" }).click()
  await expect(rows).toHaveCount(3)
  // Text search by ticket number and by product.
  await filter.getByLabel("Ticket number or product").fill(yt.ref)
  await apply()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText(yt.ref)
  await filter.getByLabel("Ticket number or product").fill("no such product")
  await apply()
  await expect(list.getByText("No packages match these filters.")).toBeVisible()
  await filter.getByRole("button", { name: "Clear filters" }).click()
  await expect(rows).toHaveCount(3)

  // Each package expands to its merged timeline; failures and rebuilds show.
  const ytRow = rows.filter({ hasText: "YouTube Shorts" })
  await expect(ytRow).toContainText("1 failed attempt")
  await expect(ytRow).toContainText("1 rebuild")
  await ytRow.getByRole("button").first().click()
  const items = ytRow
    .getByRole("list", { name: "Package timeline" })
    .getByRole("listitem")
  await expect(items.first()).toContainText("Package files rebuilt")
  await expect(items).toHaveCount(5)
  await expect(ytRow).toContainText("Simulated posting FAILED")
  // Times are in the owner's zone (Tempo's), never UTC.
  await expect(ytRow).toContainText("(Asia/Manila)")
  await expect(ytRow).not.toContainText("UTC")
  await expect(ytRow).toContainText(
    /Prepared \w{3}, \w{3} \d+, \d{4}, \d\d:\d\d \(Asia\/Manila\)/,
  )
  // Read-only: no action buttons on this page.
  for (const name of [
    "Export package",
    "Retract package…",
    "Rebuild package",
    "Review and simulate…",
  ])
    await expect(page.getByRole("button", { name })).toHaveCount(0)
  // Pagination buttons exist and are disabled for three packages.
  await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Next" })).toBeDisabled()
  // The API validates its query.
  expect(
    (await request.get("/api/relay/history?status=published")).status(),
  ).toBe(400)
  expect((await request.get("/api/relay/history?offset=-1")).status()).toBe(400)
  expect(
    (await request.get("/api/relay/history?status=retracted")).status(),
  ).toBe(200)
  expect(blocked).toEqual([])
})

test("B3: write routes still need demo mode and every social domain stays blocked", async ({
  page,
  request,
}) => {
  await guardNetwork(page)
  // The blocked social fetches below fail on purpose.
  allowConsoleError(page, /net::ERR_FAILED/)
  // A foreign origin can't reach the write routes.
  const refused = await request.post(
    `/api/relay/publications/${yt.id}/retract`,
    {
      headers: {
        origin: "https://www.tiktok.com",
        "sec-fetch-site": "cross-site",
      },
      data: {
        requestId: rid(),
        expectedRevision: 1,
        reason: "x",
        confirmed: true,
      },
    },
  )
  expect(refused.status()).toBe(403)
  for (const url of [
    "https://www.tiktok.com/",
    "https://www.youtube.com/",
    "https://www.instagram.com/",
  ]) {
    await page.goto("/relay")
    const result = await page.evaluate(
      (u) =>
        fetch(u, { mode: "no-cors" }).then(
          () => "reached",
          () => "blocked",
        ),
      url,
    )
    expect(result, url).toBe("blocked")
  }
  expect(blocked.length).toBeGreaterThan(0)
  blocked.length = 0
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

    test(`Relay history fits and works by keyboard (${viewport.width} px)`, async ({
      page,
    }) => {
      await guardNetwork(page)
      await page.emulateMedia({ colorScheme: "dark" })
      await page.goto("/relay/history")
      await expect(
        page.getByRole("form", { name: "Filter publication history" }),
      ).toBeVisible()
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
      const first = page
        .getByRole("region", { name: "Packages" })
        .getByRole("button", { expanded: false })
        .first()
      await first.focus()
      await page.keyboard.press("Enter")
      await expect(
        page.getByRole("list", { name: "Package timeline" }).first(),
      ).toBeVisible()
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
      // The retract dialog fits and closes with Escape.
      await page.goto("/relay")
      await page
        .getByRole("region", { name: "Simulated" })
        .getByRole("button")
        .first()
        .click()
      await page.getByRole("button", { name: "Retract package…" }).click()
      const dialog = page.getByRole("alertdialog")
      await expect(dialog).toBeVisible()
      const box = await dialog.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width)
      await page.keyboard.press("Escape")
      await expect(dialog).toHaveCount(0)
      expect(blocked).toEqual([])
    })
  })
}
