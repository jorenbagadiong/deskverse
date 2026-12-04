import {
  expect,
  member,
  noHorizontalOverflow,
  officeView,
  openOffice,
  SEVEN,
  test,
  trackExternalRequests,
} from "./fixtures"

/** Runs at 375, 360 and 768 px (see playwright.config.ts). */
test.describe("2D office (mobile and tablet)", () => {
  test("fits the screen with the office above the cards, no overflow", async ({
    page,
  }) => {
    const external = trackExternalRequests(page)
    await openOffice(page)
    expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
    const view = await officeView(page).boundingBox()
    const cards = await page
      .getByRole("region", { name: "Employees" })
      .boundingBox()
    const width = page.viewportSize()!.width
    expect(view && cards && cards.y >= view.y + view.height).toBeTruthy()
    // Full width minus the page gutters (16 px a side on phones, 32 on tablets).
    expect(view!.width).toBeGreaterThanOrEqual(width - 64)
    expect(view!.height).toBeGreaterThanOrEqual(22 * 16 - 1)
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Reset view" })).toBeVisible()
    await expect(
      page.getByRole("radio", { name: "Entire office" }),
    ).toBeVisible()
    // The room strip scrolls sideways inside the view instead of overflowing.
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
    for (const name of SEVEN) {
      await member(page, name).tap()
      await expect(page.locator("#employee-details-title")).toHaveText(name)
    }
  })

  test("the status card is a bottom sheet on phones", async ({ page }) => {
    await openOffice(page)
    await member(page, "Quill").tap()
    const card = officeView(page).locator("[data-status-card]")
    await expect(card).toBeVisible()
    const box = (await card.boundingBox())!
    const view = (await officeView(page).boundingBox())!
    const width = page.viewportSize()!.width
    if (width < 640) {
      // Pinned to the bottom of the office view, nearly full width.
      expect(view.y + view.height - (box.y + box.height)).toBeLessThan(12)
      expect(box.width).toBeGreaterThan(view.width - 24)
    } else {
      expect(box.width).toBeLessThan(view.width / 2)
    }
    await card.getByRole("button", { name: /Close/ }).tap()
    await expect(card).toHaveCount(0)
  })

  test("room switcher works on touch, including private offices", async ({
    page,
  }) => {
    await openOffice(page)
    for (const name of ["Pantry", "Tempo's office"]) {
      const radio = page.getByRole("radio", { name, exact: true })
      await radio.tap()
      await expect(radio).toBeChecked()
    }
  })
})
