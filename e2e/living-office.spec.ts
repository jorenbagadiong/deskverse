import type { Page } from "@playwright/test"

import {
  clearInteractionState,
  closeDetails,
  expect,
  frames,
  member,
  nameplate,
  officeView,
  openDetails,
  openOffice,
  test,
  trackExternalRequests,
  waitForCameraSettled,
  waitForIdleScene,
} from "./fixtures"

const location = (page: Page) => page.locator("[data-location]")
const movement = (page: Page) => page.getByRole("group", { name: "Location" })
const moveButton = (page: Page, name: string) =>
  movement(page).getByRole("button", { name, exact: true })
const card = (page: Page) => officeView(page).locator("[data-status-card]")
const transform = (page: Page, name: string) =>
  nameplate(page, name).evaluate((el) => (el as HTMLElement).style.transform)

test.describe("living office: walking (desktop)", () => {
  test("walks from the office to the pantry, the meeting room and back, status untouched", async ({
    page,
  }) => {
    const external = trackExternalRequests(page)
    await openOffice(page)
    await openDetails(page, "Quill")
    await expect(location(page)).toHaveText("At workstation · Quill's office")
    const before = await transform(page, "Quill")

    await moveButton(page, "Visit the pantry").click()
    await expect(location(page)).toHaveText("Walking to the pantry")
    // The nameplate (and the card) follow the walker. (With the drawer
    // closed: the card then has room to stand beside them.)
    await closeDetails(page)
    await expect.poll(() => transform(page, "Quill")).not.toBe(before)
    const cardAt = await card(page).evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--card-x"),
    )
    await expect
      .poll(() =>
        card(page).evaluate((el) =>
          getComputedStyle(el).getPropertyValue("--card-x"),
        ),
      )
      .not.toBe(cardAt)
    await expect(card(page).locator("[data-card-location]")).toHaveText(
      "Pantry · coffee island",
      { timeout: 30_000 },
    )
    // The drawer stands in for the Activity panel; closed, Activity is back.
    await expect(
      page.locator("[data-activity-kind='movement']").first(),
    ).toHaveText("Coffee break")
    await openDetails(page)
    await expect(page.locator("[data-status-badge]")).toHaveText("Idle")

    await moveButton(page, "Go to the meeting room").click()
    await expect(location(page)).toHaveText("Walking to the meeting room")
    await expect(location(page)).toHaveText("Meeting Room · conference table", {
      timeout: 30_000,
    })
    await moveButton(page, "Return to workstation").click()
    await expect(location(page)).toHaveText("At workstation · Quill's office", {
      timeout: 30_000,
    })
    expect(external).toEqual([])
  })

  test("stop interrupts a walk mid-corridor", async ({ page }) => {
    await openOffice(page)
    await openDetails(page, "Vera")
    await moveButton(page, "Rest in the lounge").click()
    await expect(location(page)).toHaveText("Walking to the lounge")
    await page.waitForTimeout(1200)
    await moveButton(page, "Stop").click()
    await expect(location(page)).not.toHaveText("Walking to the lounge")
    await expect(moveButton(page, "Stop")).toBeDisabled()
    // The camera eases onto where she stopped; then nothing moves any more.
    await waitForCameraSettled(page)
    await expect(location(page)).not.toHaveText(/sofa/)
    await moveButton(page, "Return to workstation").click()
    await expect(location(page)).toHaveText("At workstation · Vera's office", {
      timeout: 30_000,
    })
  })

  test("every movement button explains when it can't be used", async ({
    page,
  }) => {
    await openOffice(page)
    // At the desk: no need to return, nothing to stop.
    await openDetails(page, "Ledger")
    await expect(moveButton(page, "Return to workstation")).toBeDisabled()
    await expect(moveButton(page, "Return to workstation")).toHaveAttribute(
      "title",
      "Already at the workstation",
    )
    await expect(moveButton(page, "Stop")).toHaveAttribute(
      "title",
      "Not walking",
    )
    for (const name of [
      "Visit the pantry",
      "Rest in the lounge",
      "Go to a gaming station",
      "Go to the meeting room",
    ])
      await expect(moveButton(page, name)).toBeEnabled()
    // Working: busy, so no breaks.
    await openDetails(page, "Scout")
    await expect(moveButton(page, "Visit the pantry")).toBeDisabled()
    await expect(page.getByText(/Breaks: Busy with a task/)).toBeVisible()
    // Three gaming stations: the fourth player finds them all taken.
    for (const name of ["Quill", "Vera", "Tempo"]) {
      await openDetails(page, name)
      await moveButton(page, "Go to a gaming station").click()
    }
    await openDetails(page, "Ledger")
    await expect(moveButton(page, "Go to a gaming station")).toBeDisabled()
    await expect(moveButton(page, "Go to a gaming station")).toHaveAttribute(
      "title",
      "All spots are taken",
    )
  })

  test("free roam gets idle colleagues up, and the switch turns it off", async ({
    page,
  }) => {
    await openOffice(page, { roam: true })
    const roam = page.getByRole("switch", { name: /Free roam/ })
    await expect(roam).toBeChecked()
    // Someone idle gets up within a couple of ticks; workers stay put.
    await expect(
      page.locator("[data-activity-kind='movement']").first(),
    ).toBeVisible({ timeout: 15_000 })
    await openDetails(page, "Scout")
    await expect(location(page)).toHaveText("At workstation · Scout's office")
    await roam.click()
    await expect(roam).not.toBeChecked()
  })
})

test.describe("living office: reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } })

  test("draws nothing while idle, and moves are instant", async ({ page }) => {
    await openOffice(page)
    await waitForIdleScene(page)
    const before = await frames(page)
    await page.waitForTimeout(2500)
    expect(await frames(page), "no continuous drawing").toBe(before)

    await openDetails(page, "Quill")
    await movement(page)
      .getByRole("button", { name: "Rest in the lounge" })
      .click()
    await expect(location(page)).toHaveText("Gaming & Rest Lounge · sofa")
    await expect(member(page, "Quill")).toContainText("Resting")
    await movement(page)
      .getByRole("button", { name: "Go to the meeting room" })
      .click()
    await expect(location(page)).toHaveText("Meeting Room · conference table")
    // A working task brings them straight back to the desk.
    await page
      .getByRole("radiogroup", { name: "Set state directly" })
      .getByRole("radio", { name: "Working" })
      .click()
    await expect(location(page)).toHaveText("At workstation · Quill's office")
  })

  test("zoom and reset are exact under reduced motion", async ({ page }) => {
    await openOffice(page)
    await waitForIdleScene(page)
    const canvas = officeView(page).getByTestId("office-canvas")
    // Compare only the drawing: mask the DOM controls on top of it.
    const overlays = [
      page.getByRole("toolbar", { name: "Camera" }),
      page.getByRole("radiogroup", { name: "Rooms" }),
      page.getByRole("radiogroup", { name: "Office display" }),
      page.getByRole("button", { name: "Enter fullscreen" }),
      page.getByText("Simulated").first(),
    ]
    const shot = () => canvas.screenshot({ mask: overlays })
    await clearInteractionState(page)
    const initial = await shot()
    await page.getByRole("button", { name: "Zoom in" }).click()
    await waitForIdleScene(page)
    await clearInteractionState(page)
    expect(Buffer.compare(initial, await shot())).not.toBe(0)
    await page.getByRole("button", { name: "Reset view" }).click()
    await waitForIdleScene(page)
    await clearInteractionState(page)
    expect(
      Buffer.compare(initial, await shot()),
      "reset restores the view",
    ).toBe(0)
  })
})

test.describe("living office: layout and fullscreen", () => {
  test("the office fills the window below the header, panels inside it", async ({
    page,
  }) => {
    await openOffice(page)
    const view = (await officeView(page).boundingBox())!
    const { width, height } = page.viewportSize()!
    const header = (await page.locator("[data-site-header]").boundingBox())!
    // Full width, and exactly the window minus the header: no page scroll.
    expect(view.width).toBe(width)
    expect(view.y).toBeCloseTo(header.y + header.height, 0)
    expect(view.y + view.height).toBeCloseTo(height, 0)
    expect(
      await page.evaluate(
        () => document.scrollingElement!.scrollHeight <= innerHeight,
      ),
    ).toBe(true)
    // Team and Activity are panels inside the office, not cards below it.
    for (const name of ["Team", "Activity"]) {
      const panel = (await page
        .getByRole("complementary", { name })
        .boundingBox())!
      expect(panel.y).toBeGreaterThanOrEqual(view.y)
      expect(panel.y + panel.height).toBeLessThanOrEqual(view.y + view.height)
    }
  })

  test("enters and leaves fullscreen, keeping the office and selection", async ({
    page,
  }) => {
    await openOffice(page)
    await member(page, "Pixel").click()
    await officeView(page)
      .getByTestId("office-canvas")
      .evaluate((el) => el.setAttribute("data-e2e-mark", "same"))

    await page.getByRole("button", { name: "Enter fullscreen" }).click()
    await expect(officeView(page)).toHaveAttribute("data-fullscreen", "")
    await expect
      .poll(() => page.evaluate(() => !!document.fullscreenElement))
      .toBe(true)
    await expect(card(page)).toHaveAttribute("data-status-card", "pixel")
    const f0 = await frames(page)
    await expect.poll(() => frames(page)).toBeGreaterThan(f0) // reframed after resize

    // Leaving by the browser (as Escape does) restores the layout too.
    await page.evaluate(() => document.exitFullscreen())
    await expect(officeView(page)).not.toHaveAttribute("data-fullscreen", "")
    await expect(
      page.getByRole("button", { name: "Enter fullscreen" }),
    ).toBeVisible()
    await expect(
      officeView(page).locator("canvas[data-e2e-mark='same']"),
    ).toHaveCount(1)
    await expect(card(page)).toHaveAttribute("data-status-card", "pixel")
  })

  test("a rejected fullscreen request shows a notice instead of failing", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Element.prototype.requestFullscreen = () =>
        Promise.reject(new TypeError("Permissions check failed"))
    })
    await openOffice(page)
    await page.getByRole("button", { name: "Enter fullscreen" }).click()
    await expect(page.getByRole("status")).toContainText(
      "Fullscreen isn't available here",
    )
    await expect(officeView(page)).not.toHaveAttribute("data-fullscreen", "")
    await page.getByRole("button", { name: "Dismiss" }).click()
    await expect(page.getByRole("status")).toHaveCount(0)
  })
})
