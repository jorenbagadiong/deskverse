import type { Page } from "@playwright/test"

import { expect, noHorizontalOverflow, test } from "./fixtures"

/**
 * Relay on the owner's server (DV-007B3): demo mode is off, so Relay and
 * its history are read-only.
 *
 * - At migration 0009 (the owner's database today): no Relay tables exist.
 *   playwright.config.ts starts a scratch server at exactly 0009 with demo
 *   mode off (127.0.0.1:3221, `RELAY_DEMO_AT_0009=1 yarn relay:demo`) and
 *   these tests use it. They never skip: if that server isn't there they
 *   fail. (With E2E_BASE_URL set, start it yourself; E2E_RELAY_0009_URL
 *   overrides its address.)
 * - At the current migration (the shared test database): installed, still
 *   read-only.
 */

const AT_0009 = process.env.E2E_RELAY_0009_URL ?? "http://127.0.0.1:3221"
const SOCIAL =
  /(^|\.)(tiktok|tiktokv|youtube|youtu|googleapis|googlevideo|ytimg|instagram|cdninstagram|facebook|fbcdn)\.(com|be|net)$/i
const WRITES = [
  "Export package",
  "Review and simulate…",
  "Retract package…",
  "Rebuild package",
  "Check integrity",
  "Prepare package…",
  "Save post text",
]
const WRITE_ROUTES = ["retract", "rebuild", "export", "simulate", "check"]
const ID = "11111111-1111-4111-8111-111111111111"

/** Each write route's own body (they reject anything else with 400). */
const bodyFor = (op: string) => {
  const requestId = crypto.randomUUID()
  if (op === "check") return undefined
  if (op === "rebuild") return { requestId }
  if (op === "export") return { requestId, expectedRevision: 1 }
  if (op === "simulate")
    return { requestId, expectedRevision: 1, confirmed: true }
  return { requestId, expectedRevision: 1, reason: "x", confirmed: true }
}

async function guard(page: Page, blocked: string[]) {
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

const noWriteButtons = async (page: Page) => {
  for (const name of WRITES)
    await expect(page.getByRole("button", { name })).toHaveCount(0)
}

test.describe("at migration 0009 (no Relay tables)", () => {
  test("the server really is at 0009 with demo mode off", async ({
    request,
  }) => {
    const overview = await request.get(`${AT_0009}/api/relay`)
    expect(overview.status(), "the 0009 server must be running").toBe(200)
    const body = await overview.json()
    expect(body.installed).toBe(false)
    expect(body.mode.demo).toBe(false)
    expect(body.publications).toEqual([])
    expect(body.activity).toEqual([])
  })

  test("Relay is read-only and says Relay's tables aren't installed", async ({
    page,
  }) => {
    const blocked: string[] = []
    await guard(page, blocked)
    await page.goto(`${AT_0009}/relay`)
    await expect(
      page.getByRole("heading", { level: 1, name: "Relay Publishing" }),
    ).toBeVisible()
    await expect(
      page.getByText("Read-only.", { exact: false }).first(),
    ).toBeVisible()
    await expect(
      page.getByText(/migration 0010\) aren't installed/),
    ).toBeVisible()
    await expect(page.getByText("Isolated demo environment.")).toHaveCount(0)
    await noWriteButtons(page)
    await expect(
      page.getByRole("link", { name: "Open publication history" }),
    ).toBeVisible()
    expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
    expect(blocked).toEqual([])
  })

  test("Relay history says publishing isn't set up, with no write controls", async ({
    page,
    request,
  }) => {
    const blocked: string[] = []
    await guard(page, blocked)
    await page.goto(`${AT_0009}/relay/history`)
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Relay publication history",
      }),
    ).toBeVisible()
    await expect(
      page.getByRole("form", { name: "Filter publication history" }),
    ).toBeVisible()
    await expect(
      page.getByText("Publishing isn't set up on this database yet"),
    ).toBeVisible()
    await noWriteButtons(page)
    expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
    const api = await request.get(`${AT_0009}/api/relay/history`)
    expect(api.status()).toBe(200)
    expect(await api.json()).toMatchObject({
      installed: false,
      items: [],
      hasMore: false,
    })
    expect(blocked).toEqual([])
  })

  test("every write route is refused", async ({ request }) => {
    for (const op of WRITE_ROUTES) {
      const refused = await request.post(
        `${AT_0009}/api/relay/publications/${ID}/${op}`,
        { data: bodyFor(op) },
      )
      expect(refused.status(), op).toBe(403)
    }
    for (const path of ["/api/relay/post-texts", "/api/relay/publications"]) {
      const refused = await request.post(`${AT_0009}${path}`, {
        data: { requestId: crypto.randomUUID() },
      })
      expect([400, 403], path).toContain(refused.status())
      expect(refused.status(), path).not.toBe(200)
    }
  })
})

test.describe("at the current migration (shared test database)", () => {
  test("Relay and its history are read-only", async ({ page, request }) => {
    const blocked: string[] = []
    await guard(page, blocked)
    const overview = await request.get("/api/relay")
    expect(overview.status()).toBe(200)
    const body = await overview.json()
    expect(body.installed).toBe(true)
    expect(body.mode.demo).toBe(false)

    await page.goto("/relay")
    await expect(
      page.getByText("Read-only.", { exact: false }).first(),
    ).toBeVisible()
    await expect(page.getByText("Isolated demo environment.")).toHaveCount(0)
    await noWriteButtons(page)

    await page.goto("/relay/history")
    await expect(
      page.getByRole("form", { name: "Filter publication history" }),
    ).toBeVisible()
    await expect(page.getByRole("region", { name: "Packages" })).toBeVisible()
    await noWriteButtons(page)
    const history = await request.get("/api/relay/history")
    expect(history.status()).toBe(200)
    expect((await history.json()).installed).toBe(true)
    for (const op of WRITE_ROUTES) {
      const refused = await request.post(
        `/api/relay/publications/${ID}/${op}`,
        { data: bodyFor(op) },
      )
      expect(refused.status(), op).toBe(403)
    }
    expect(blocked).toEqual([])
  })
})
