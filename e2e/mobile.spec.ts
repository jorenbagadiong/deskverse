import type { Page } from "@playwright/test"

import {
  detailsPanel,
  expect,
  member,
  noHorizontalOverflow,
  officeView,
  openOffice,
  SEVEN,
  showTeam,
  test,
  trackExternalRequests,
} from "./fixtures"

/** Runs at 375, 360 and 768 px (see playwright.config.ts). */
const narrow = (page: Page) => page.viewportSize()!.width < 768
const tabs = (page: Page) =>
  page.getByRole("navigation", { name: "Office panels" })

/** Phones: the Rooms tab opens the room switcher; tablets show it below. */
async function showRooms(page: Page) {
  const rooms = page.getByRole("radiogroup", { name: "Rooms" })
  if (narrow(page) && !(await rooms.isVisible()))
    await tabs(page).getByRole("button", { name: "Rooms" }).tap()
  await expect(rooms).toBeVisible()
}

test.describe("2D office (mobile and tablet)", () => {
  test("fills the screen below the header with no scroll or overflow", async ({
    page,
  }) => {
    const external = trackExternalRequests(page)
    await openOffice(page)
    expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
    expect(
      await page.evaluate(
        () => document.scrollingElement!.scrollHeight <= innerHeight,
      ),
    ).toBe(true)
    const view = (await officeView(page).boundingBox())!
    const { width, height } = page.viewportSize()!
    expect(view.width).toBe(width)
    expect(view.y + view.height).toBeCloseTo(height, 0)
    // Zoom buttons: in the top bar on phones, bottom-left on tablets.
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Reset view" })).toBeVisible()
    if (narrow(page)) {
      // No side panels; bottom tabs instead.
      await expect(tabs(page)).toBeVisible()
    } else {
      // 768–1279 px: Team as a portrait strip (expanded by openOffice),
      // Activity as an icon.
      await expect(
        page.getByRole("button", { name: /^Expand Activity/ }),
      ).toBeVisible()
    }
    await showRooms(page)
    await expect(
      page.getByRole("radio", { name: "Entire office" }),
    ).toBeVisible()
    // The room strip scrolls sideways (or wraps in its sheet) instead of
    // overflowing.
    const rooms = (await page
      .getByRole("radiogroup", { name: "Rooms" })
      .boundingBox())!
    expect(rooms.x + rooms.width).toBeLessThanOrEqual(width)
    expect(external).toEqual([])
  })

  test("every employee can be selected by tapping the list", async ({
    page,
  }) => {
    await openOffice(page)
    const card = officeView(page).locator("[data-status-card]")
    for (const name of SEVEN) {
      await showTeam(page)
      await member(page, name).tap()
      await expect(card).toHaveAttribute("data-status-card", name.toLowerCase())
    }
  })

  test("the status card and the drawer are bottom sheets on phones", async ({
    page,
  }) => {
    await openOffice(page)
    await showTeam(page)
    await member(page, "Quill").tap()
    const card = officeView(page).locator("[data-status-card]")
    await expect(card).toBeVisible()
    const view = (await officeView(page).boundingBox())!
    // Measured after the entrance animation (it scales in).
    await expect
      .poll(async () => (await card.boundingBox())!.width)
      .toBeGreaterThan(narrow(page) ? view.width - 24 : 0)
    const box = (await card.boundingBox())!
    if (narrow(page)) {
      // Above the bottom tabs, nearly full width.
      const bar = (await tabs(page).boundingBox())!
      expect(box.y + box.height).toBeLessThanOrEqual(bar.y + 1)
      expect(bar.y - (box.y + box.height)).toBeLessThan(24)
      expect(box.width).toBeGreaterThan(view.width - 24)
      // More: the details open as a sheet too.
      await card.getByRole("button", { name: "More" }).tap()
      const sheet = detailsPanel(page)
      await expect(sheet).toBeVisible()
      await expect
        .poll(async () => (await sheet.boundingBox())!.width)
        .toBeGreaterThan(view.width - 24)
      await sheet
        .getByRole("button", { name: "Close Details", exact: true })
        .tap()
      await expect(sheet).toHaveCount(0)
      await expect(card).toBeVisible()
    } else {
      expect(box.width).toBeLessThan(view.width / 2)
    }
    await card.getByRole("button", { name: /Close/ }).first().tap()
    await expect(card).toHaveCount(0)
  })

  test("room switcher works on touch, including private offices", async ({
    page,
  }) => {
    await openOffice(page)
    for (const name of ["Pantry", "Tempo's office"]) {
      await showRooms(page)
      const radio = page.getByRole("radio", { name, exact: true })
      await radio.tap()
      if (narrow(page)) {
        // Picking a room closes the sheet; the choice holds.
        await showRooms(page)
      }
      await expect(page.getByRole("radio", { name, exact: true })).toBeChecked()
    }
  })

  test("Team and Activity open as bottom sheets from the tabs (phones)", async ({
    page,
  }) => {
    test.skip(!narrow(page), "bottom tabs are for phones")
    await openOffice(page)
    for (const name of ["Team", "Activity", "Rooms"]) {
      await tabs(page).getByRole("button", { name }).tap()
      const sheet = page.getByRole("complementary", { name })
      await expect(sheet).toBeVisible()
      await expect(tabs(page).getByRole("button", { name })).toHaveAttribute(
        "aria-expanded",
        "true",
      )
      await sheet
        .getByRole("button", { name: `Close ${name}`, exact: true })
        .tap()
      await expect(sheet).toHaveCount(0)
    }
  })
})
