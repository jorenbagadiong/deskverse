import path from "node:path"

import type { Page } from "@playwright/test"

import {
  detailsPanel,
  expect,
  frames,
  member,
  nameplate,
  officeView,
  openDetails,
  openOffice,
  SEVEN,
  test,
  trackExternalRequests,
  waitForCameraSettled,
} from "./fixtures"

/**
 * The full-screen office (DV-002C Phase 3): the office fills the window
 * below the header with no page scroll, and the Team, Activity and detail
 * panels are overlays inside it.
 *
 * OFFICE_SCREENSHOTS=<folder> also saves screenshots for the report.
 */

const SHOTS = process.env.OFFICE_SCREENSHOTS
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  await page.mouse.move(2, 2)
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

const noVerticalScroll = (page: Page) =>
  page.evaluate(() => document.scrollingElement!.scrollHeight <= innerHeight)

const panel = (page: Page, name: string) =>
  page.getByRole("complementary", { name })
const card = (page: Page) => officeView(page).locator("[data-status-card]")

/** The free area between the open panels (page coordinates). */
async function freeArea(page: Page) {
  return page.evaluate(() => {
    const root = document
      .querySelector("[aria-label='Office view']")!
      .getBoundingClientRect()
    const area = {
      left: root.left,
      right: root.right,
      top: root.top,
      bottom: root.bottom,
    }
    for (const el of document.querySelectorAll<HTMLElement>(
      "[data-occluder]",
    )) {
      const b = el.getBoundingClientRect()
      if (!b.width || !b.height) continue
      const side = el.dataset.occluder
      if (side === "left") area.left = Math.max(area.left, b.right)
      if (side === "right") area.right = Math.min(area.right, b.left)
      if (side === "top") area.top = Math.max(area.top, b.bottom)
      if (side === "bottom") area.bottom = Math.min(area.bottom, b.top)
    }
    return area
  })
}

const officeZoom = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __deskverseOffice: { zoom: number } })
        .__deskverseOffice.zoom,
  )

test.describe("full-screen layout", () => {
  for (const [width, height] of [
    [1920, 1080],
    [1440, 900],
    [1280, 800],
    [1024, 768],
    [768, 1024],
    [390, 844],
    [375, 667],
  ] as const)
    test(`no vertical page scroll at ${width}×${height}`, async ({ page }) => {
      const external = trackExternalRequests(page)
      await page.setViewportSize({ width, height })
      await openOffice(page)
      expect(await noVerticalScroll(page)).toBe(true)
      const view = (await officeView(page).boundingBox())!
      const header = (await page.locator("[data-site-header]").boundingBox())!
      expect(view.width).toBe(width)
      expect(view.y).toBeCloseTo(header.y + header.height, 0)
      expect(view.y + view.height).toBeCloseTo(height, 0)
      // The canvas fills the office area.
      const canvas = (await officeView(page)
        .getByTestId("office-canvas")
        .boundingBox())!
      expect(canvas.width).toBeCloseTo(view.width, 0)
      expect(canvas.height).toBeCloseTo(view.height, 0)
      // The intro moved into ⓘ; the heading stays for screen readers.
      await expect(
        page.getByRole("heading", { level: 1, name: /office/ }),
      ).toBeAttached()
      expect(external).toEqual([])
    })

  test("panels collapse and expand by click and keyboard, and are remembered", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await openOffice(page)
    await expect(panel(page, "Team")).not.toHaveAttribute("data-collapsed")
    await shot(page, "1920x1080-panels-open")
    // Click: Team collapses to the portrait strip, then expands.
    await page.getByRole("button", { name: "Collapse Team" }).click()
    await expect(panel(page, "Team")).toHaveAttribute("data-collapsed", "")
    await expect(
      page.getByRole("button", { name: "Expand Team" }),
    ).toBeFocused()
    // Keyboard: Enter on the focused expand button.
    await page.keyboard.press("Enter")
    await expect(page.getByRole("radiogroup", { name: /Team/ })).toBeVisible()
    // Activity collapses to an icon.
    await page.getByRole("button", { name: "Collapse Activity" }).focus()
    await page.keyboard.press("Space")
    await expect(
      page.getByRole("button", { name: /^Expand Activity/ }),
    ).toBeVisible()
    await page.getByRole("button", { name: "Collapse Team" }).click()
    await shot(page, "1920x1080-panels-collapsed")
    // Remembered for the session.
    await page.reload()
    await expect(panel(page, "Team")).toHaveAttribute("data-collapsed", "")
    await expect(
      page.getByRole("button", { name: /^Expand Activity/ }),
    ).toBeVisible()
  })

  test("collapsed Activity counts what's new", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await openOffice(page)
    await page.getByRole("button", { name: "Collapse Activity" }).click()
    await openDetails(page, "Quill")
    await page.getByRole("button", { name: "Visit the pantry" }).click()
    await page.keyboard.press("Escape")
    await expect(
      page.getByRole("button", { name: /^Expand Activity \(\d+ new\)/ }),
    ).toBeVisible()
    await page.getByRole("button", { name: /^Expand Activity/ }).click()
    await expect(panel(page, "Activity")).toContainText("coffee break")
  })

  test("More opens the drawer in place of Activity; Escape closes it, then the card", async ({
    page,
  }) => {
    await openOffice(page)
    await member(page, "Vera").click()
    await expect(card(page)).toHaveAttribute("data-status-card", "vera")
    await expect(panel(page, "Activity")).toBeVisible()
    const more = card(page).getByRole("button", { name: "More" })
    await expect(more).toHaveAttribute("aria-expanded", "false")
    await more.click()
    await expect(detailsPanel(page)).toBeVisible()
    await expect(panel(page, "Activity")).toHaveCount(0)
    // The drawer stands in for the floating card; Vera stays selected.
    await expect(card(page)).toHaveCount(0)
    await expect(member(page, "Vera")).toBeChecked()
    await expect(
      page.getByRole("heading", { name: "Simulated actions" }),
    ).toBeVisible()
    await shot(page, "drawer-open-demo")
    await page.keyboard.press("Escape")
    await expect(detailsPanel(page)).toHaveCount(0)
    await expect(panel(page, "Activity")).toBeVisible()
    await expect(card(page)).toHaveAttribute("data-status-card", "vera")
    await expect(more).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(card(page)).toHaveCount(0)
  })

  test("a selected colleague stays in the free area, never under a panel", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openOffice(page)
    for (const name of SEVEN) {
      await member(page, name).click()
      await waitForCameraSettled(page)
      const area = await freeArea(page)
      const plate = (await nameplate(page, name).boundingBox())!
      const cx = plate.x + plate.width / 2
      expect(cx, name).toBeGreaterThan(area.left)
      expect(cx, name).toBeLessThan(area.right)
      expect(plate.y, name).toBeGreaterThan(area.top)
      expect(plate.y, name).toBeLessThan(area.bottom)
    }
    // With the drawer open too.
    await openDetails(page, "Ledger")
    await waitForCameraSettled(page)
    const area = await freeArea(page)
    const plate = (await nameplate(page, "Ledger").boundingBox())!
    expect(plate.x + plate.width / 2).toBeLessThan(area.right)
    expect(plate.x + plate.width / 2).toBeGreaterThan(area.left)
    await shot(page, "1280x800-panels-open")
  })

  test("Entire office reaches 2× at 1920×1080 with both panels open", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await openOffice(page)
    await expect(panel(page, "Team")).not.toHaveAttribute("data-collapsed")
    await expect(panel(page, "Activity")).toBeVisible()
    await expect.poll(() => officeZoom(page)).toBe(2)
    // Reset view lands on the same whole step.
    await page.getByRole("button", { name: "Zoom in" }).click()
    await page.getByRole("button", { name: "Reset view" }).click()
    await expect.poll(() => officeZoom(page)).toBe(2)
  })

  test("phones: one row of top controls; the rest is in the ⋯ menu", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await openOffice(page)
    const bar = page.locator("[data-top-bar]")
    // One row: about one control high.
    expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(40)
    await expect(bar.getByText("Simulated")).toBeVisible()
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible()
    await expect(
      page.getByRole("radiogroup", { name: "Office mode" }),
    ).toHaveCount(0)
    await page.getByRole("button", { name: "Office menu" }).click()
    const menu = page.getByRole("dialog", { name: "Office menu" })
    await expect(
      menu.getByRole("radiogroup", { name: "Office mode" }),
    ).toBeVisible()
    await expect(
      menu.getByRole("radiogroup", { name: "Office display" }),
    ).toBeVisible()
    await expect(menu.getByText("About this office")).toBeVisible()
    await menu.getByRole("radio", { name: "Floor plan" }).click()
    await expect(officeView(page).locator("[data-floor-plan]")).toBeVisible()
    expect(await noVerticalScroll(page)).toBe(true)
  })

  test("phones: the Team sheet says Team once", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await openOffice(page)
    await page
      .getByRole("navigation", { name: "Office panels" })
      .getByRole("button", { name: "Team" })
      .click()
    const sheet = panel(page, "Team")
    await expect(sheet).toBeVisible()
    // One visible title: the sheet's own. The list's heading is for screen
    // readers only (visually hidden), so the list keeps its name.
    await expect(
      sheet.getByRole("heading", { name: "Team", level: 2 }).first(),
    ).toBeVisible()
    await expect(sheet.locator("#team-heading")).toHaveClass(/sr-only/)
    const shown = await sheet
      .getByText("Team", { exact: true })
      .evaluateAll(
        (els) =>
          els.filter((el) => el.getBoundingClientRect().width > 2).length,
      )
    expect(shown).toBe(1)
    // The list keeps its accessible name.
    await expect(page.getByRole("radiogroup", { name: "Team" })).toBeVisible()
  })

  test("768–1279 px: a compact status card", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await openOffice(page)
    await member(page, "Vera").click()
    const c = card(page)
    await expect(c).toHaveAttribute("data-compact", "")
    await expect
      .poll(async () => (await c.boundingBox())!.width)
      .toBeLessThanOrEqual(241)
    await expect(c.locator("[data-card-right-now]")).toBeVisible()
    await expect(c.getByRole("button", { name: "More" })).toBeVisible()
    await expect(c.getByText("Recent")).toHaveCount(0)
    await expect(c.getByRole("link", { name: /Approval inbox/ })).toHaveCount(0)
    // The drawer still has everything.
    await c.getByRole("button", { name: "More" }).click()
    await expect(detailsPanel(page)).toContainText("Location")
  })

  test("1280×800 with panels collapsed reframes into the larger free area", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openOffice(page)
    await page.getByRole("button", { name: "Collapse Team" }).click()
    await page.getByRole("button", { name: "Collapse Activity" }).click()
    await waitForCameraSettled(page)
    await shot(page, "1280x800-panels-collapsed")
    const area = await freeArea(page)
    expect(area.left).toBeLessThan(100)
  })

  test("idle with motion allowed, only the sprite loops draw (the camera settles)", async ({
    page,
  }) => {
    await openOffice(page)
    await page.waitForTimeout(2500)
    const f0 = await frames(page)
    await page.waitForTimeout(3000)
    // Typing loops schedule ~8 frames a second; a camera that never settled
    // would draw 60.
    expect((await frames(page)) - f0).toBeLessThan(60)
  })

  test("ⓘ About this office", async ({ page }) => {
    await openOffice(page)
    await page.getByRole("button", { name: "About this office" }).click()
    const about = page.getByRole("dialog", { name: "About this office" })
    await expect(about).toBeVisible()
    await expect(about).toContainText("DV-002C · Virtual office")
    await expect(about).toContainText("Live mode shows")
    await page.keyboard.press("Escape")
    await expect(about).toHaveCount(0)
  })

  test("fullscreen keeps the panels inside the office", async ({ page }) => {
    await openOffice(page)
    await page.getByRole("button", { name: "Enter fullscreen" }).click()
    await expect(officeView(page)).toHaveAttribute("data-fullscreen", "")
    await expect(panel(page, "Team")).toBeVisible()
    await expect(panel(page, "Activity")).toBeVisible()
    await page.evaluate(() => document.exitFullscreen())
    await expect(officeView(page)).not.toHaveAttribute("data-fullscreen", "")
    expect(await noVerticalScroll(page)).toBe(true)
  })

  test("the floor plan fills the same area with the same panels", async ({
    page,
  }) => {
    await openOffice(page)
    await page.getByRole("radio", { name: "Floor plan" }).click()
    const plan = officeView(page).locator("[data-floor-plan]")
    await expect(plan).toBeVisible()
    await expect(panel(page, "Team")).toBeVisible()
    await expect(panel(page, "Activity")).toBeVisible()
    expect(await noVerticalScroll(page)).toBe(true)
    // The plan's rooms sit between the panels.
    const team = (await panel(page, "Team").boundingBox())!
    const first = (await plan.locator("section").first().boundingBox())!
    expect(first.x).toBeGreaterThanOrEqual(team.x + team.width)
    await shot(page, "floor-plan")
  })

  test("tab order: top bar → Team → office → bottom bar → Activity", async ({
    page,
  }) => {
    await openOffice(page)
    await member(page, "Scout").click()
    const order = await page.evaluate(() => {
      const pick = (sel: string) => document.querySelector(sel)!
      const items = [
        pick("[aria-label='Office mode']"),
        pick("[aria-label='Team'] [role=radiogroup]"),
        pick("[data-status-card]"),
        pick("[aria-label='Camera']"),
        pick("aside[aria-label='Activity']"),
      ]
      return items.every(
        (el, i) =>
          i === 0 ||
          !!(
            items[i - 1].compareDocumentPosition(el) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ),
      )
    })
    expect(order).toBe(true)
    // Focus rings are visible on the panel controls.
    await page.getByRole("button", { name: "Collapse Team" }).focus()
    await page.keyboard.press("Shift+Tab")
    await page.keyboard.press("Tab")
    const outline = await page.evaluate(
      () => getComputedStyle(document.activeElement as Element).outlineStyle,
    )
    expect(outline).not.toBe("none")
  })

  test("at 200% browser zoom the panels give way to bottom tabs", async ({
    page,
  }) => {
    // 1280×900 at 200% is a 640×450 CSS viewport.
    await page.setViewportSize({ width: 640, height: 450 })
    await openOffice(page)
    expect(await noVerticalScroll(page)).toBe(true)
    await expect(
      page.getByRole("navigation", { name: "Office panels" }),
    ).toBeVisible()
    await expect(panel(page, "Activity")).toHaveCount(0)
  })

  test("768×1024 and 375×667 with a bottom sheet", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 })
    await openOffice(page)
    await shot(page, "768x1024")
    await page.setViewportSize({ width: 375, height: 667 })
    await openOffice(page)
    await page
      .getByRole("navigation", { name: "Office panels" })
      .getByRole("button", { name: "Team" })
      .click()
    await expect(panel(page, "Team")).toBeVisible()
    expect(await noVerticalScroll(page)).toBe(true)
    await shot(page, "375x667-team-sheet")
  })
})

/** A live response with one colleague needing the owner and one blocked. */
function waitingState() {
  const idle: Record<string, unknown> = {
    status: "idle",
    rightNow: "Nothing to do",
    ticket: null,
    progress: null,
    needsYou: null,
    recent: [],
    links: [],
    destination: "desk",
    waitingFor: null,
    eventKey: "",
  }
  const employees = Object.fromEntries(
    ["scout", "quill", "pixel", "vera", "tempo", "relay", "ledger"].map(
      (id) => [id, idle],
    ),
  )
  employees.quill = {
    ...idle,
    status: "waiting",
    rightNow: "Waiting for you on AFT-0001",
    needsYou: "Pick a research report.",
    destination: "desk",
    waitingFor: "you",
  }
  employees.pixel = {
    ...idle,
    status: "waiting",
    rightNow: "Blocked on AFT-0001",
    needsYou: "An earlier step for this product didn't succeed.",
    destination: "desk",
    waitingFor: "blocked",
  }
  return {
    generatedAt: new Date().toISOString(),
    worker: { online: true },
    inbox: { pending: 0 },
    employees,
  }
}

test("needs-you and blocked: '!' and a padlock, in the office and the badges", async ({
  page,
}) => {
  await page.route("**/api/office/state", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(waitingState()),
    }),
  )
  await openOffice(page, { mode: "live" })
  const list = page.getByRole("radiogroup", { name: /Team/ })
  await expect(
    list.getByRole("radio", { name: /^Quill/ }).locator("[data-status-detail]"),
  ).toHaveText("Needs you")
  await expect(
    list.getByRole("radio", { name: /^Pixel/ }).locator("[data-status-detail]"),
  ).toHaveText("Blocked")
  await page.getByRole("radio", { name: "Quill's office", exact: true }).click()
  await waitForCameraSettled(page)
  await page.getByRole("button", { name: "Zoom out" }).click()
  await waitForCameraSettled(page)
  await shot(page, "padlock-and-bang")
})
