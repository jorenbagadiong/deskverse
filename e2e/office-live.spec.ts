import {
  allowConsoleError,
  expect,
  frames,
  member,
  officeView,
  openOffice,
  test,
  waitForIdleScene,
} from "./fixtures"

/**
 * Live and Demo modes without a usable database (DV-002C Phase 2). The
 * database suite (e2e/tickets-office.spec.ts) covers Live mode itself.
 */

const ENDPOINT = "**/api/office/state"
const modeButton = (
  page: import("@playwright/test").Page,
  name: "Live" | "Demo",
) =>
  page
    .getByRole("radiogroup", { name: "Office mode" })
    .getByRole("radio", { name })

test("without the database the office opens in Demo, says why, and works", async ({
  page,
}) => {
  allowConsoleError(page, /503/)
  await page.route(ENDPOINT, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: "database-unavailable",
        message: "Local PostgreSQL isn't running.",
      }),
    }),
  )
  await openOffice(page, { mode: "live" })
  await expect(officeView(page).locator("[data-office-notice]")).toHaveText(
    "Database not running: showing demo",
  )
  await expect(modeButton(page, "Demo")).toBeChecked()
  await expect(
    page.locator("p[aria-live='polite'].sr-only").first(),
  ).toHaveText("Database not running: showing demo")
  // Demo works exactly as before.
  await member(page, "Quill").click()
  await page.getByRole("button", { name: "Assign sample task" }).click()
  await expect(page.locator("[data-status-message]")).toContainText("Drafting")
  await expect(officeView(page).getByText("Simulated").first()).toBeVisible()
})

test("three failed polls in a row fall back to Demo", async ({ page }) => {
  allowConsoleError(page, /500/)
  let calls = 0
  await page.route(ENDPOINT, (route) => {
    calls++
    return route.fulfill({ status: 500, body: "{}" })
  })
  await page.clock.install()
  await openOffice(page, { mode: "live" })
  await expect.poll(() => calls).toBe(1)
  await page.clock.runFor(5_100)
  await expect.poll(() => calls).toBe(2)
  await expect(modeButton(page, "Live")).toBeChecked()
  await page.clock.runFor(5_100)
  await expect(officeView(page).locator("[data-office-notice]")).toHaveText(
    "Lost contact with the live office: showing demo",
  )
  expect(calls).toBe(3)
})

test("?mode=demo opens in Demo without asking the database", async ({
  page,
}) => {
  let calls = 0
  await page.route(ENDPOINT, (route) => {
    calls++
    return route.continue()
  })
  await openOffice(page)
  await expect(modeButton(page, "Demo")).toBeChecked()
  await page.waitForTimeout(1_000)
  expect(calls).toBe(0)
})

test.describe("reduced motion", () => {
  test("free roam is off by default; the switch still turns it on", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/office?mode=demo")
    const roam = page.getByRole("switch", { name: /Free roam/ })
    await expect(roam).not.toBeChecked()
    await roam.click()
    await expect(roam).toBeChecked()
  })

  test("Live mode idles at 0 frames across polls", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    let polls = 0
    page.on("request", (r) => {
      if (r.url().includes("/api/office/state")) polls++
    })
    await openOffice(page, { mode: "live" })
    await expect(
      officeView(page).locator("[data-live-tag]").first(),
    ).toContainText("updated")
    await waitForIdleScene(page)
    const before = await frames(page)
    const pollsBefore = polls
    await page.waitForTimeout(11_000)
    expect(polls - pollsBefore).toBeGreaterThanOrEqual(2)
    expect(await frames(page)).toBe(before)
  })
})
