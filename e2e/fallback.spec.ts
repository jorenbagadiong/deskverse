import {
  expect,
  member,
  officeView,
  openDetails,
  openOffice,
  SEVEN,
  setDirectState,
  test,
} from "./fixtures"

/**
 * Runs in the "no-webgl" project: Chrome launched with WebGL and the GPU
 * disabled. The 2D office needs neither: it draws with the Canvas 2D API.
 */
test.describe("without WebGL or a GPU", () => {
  test("still draws the office and stays fully operable", async ({ page }) => {
    await openOffice(page)
    await expect(officeView(page).locator("[data-nameplate]")).toHaveCount(7)
    await member(page, "Tempo").click()
    await expect(
      officeView(page).locator("[data-status-card]"),
    ).toHaveAttribute("data-status-card", "tempo")
  })

  test("the floor plan view lists every room with one button per employee", async ({
    page,
  }) => {
    await openOffice(page)
    await page.getByRole("radio", { name: "Floor plan" }).click()
    for (const room of [
      "Scout's office",
      "Meeting Room",
      "Pantry",
      "Gaming & Rest Lounge",
      "Reception",
      "Tempo's office",
    ])
      await expect(
        page.getByRole("heading", { level: 3, name: new RegExp(`^${room}`) }),
      ).toBeVisible()
    const deskButtons = officeView(page).locator(
      'section[aria-labelledby^="map-room-"] button',
    )
    await expect(deskButtons).toHaveCount(7)
    for (const name of SEVEN) {
      await officeView(page)
        .getByRole("button", { name: new RegExp(`^${name}`) })
        .click()
      // The same status card, docked in the free area of the floor plan.
      await expect(
        officeView(page).locator("[data-status-card]"),
      ).toHaveAttribute("data-status-card", name.toLowerCase())
    }
    await openDetails(page)
    await setDirectState(page, "Failed")
    await expect(page.locator("[data-status-badge]")).toHaveText("Failed")
    await expect(
      officeView(page).getByRole("button", { name: /^Ledger/ }),
    ).toContainText("Failed")
  })
})
