import {
  bodyPoint,
  expect,
  member,
  nameplate,
  noHorizontalOverflow,
  officeView,
  openOffice,
  ROOM_VIEWS,
  SEVEN,
  closeDetails,
  detailsPanel,
  openDetails,
  setDirectState,
  test,
  trackExternalRequests,
  waitForCameraSettled,
} from "./fixtures"

const roomRadio = (name: (typeof ROOM_VIEWS)[number]) => ({
  name,
  exact: true,
})
const card = (page: import("@playwright/test").Page) =>
  officeView(page).locator("[data-status-card]")

test.describe("2D office (desktop)", () => {
  test("renders the pixel office with all seven employees and their plaques", async ({
    page,
  }) => {
    const external = trackExternalRequests(page)
    await openOffice(page)
    const plates = officeView(page).locator("[data-nameplate]")
    await expect(plates).toHaveCount(7)
    await expect(plates).toHaveText([...SEVEN])
    await expect(
      page.getByRole("radio", roomRadio("Entire office")),
    ).toBeChecked()
    // Door plaques drawn in the canvas are also in the DOM.
    const plaques = officeView(page).getByRole("list", {
      name: "Rooms and door plaques",
    })
    await expect(plaques).toContainText("SCOUT · RESEARCH")
    await expect(plaques).toContainText("LEDGER · ANALYTICS")
    expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0)
    // Local-first: nothing leaves this computer.
    expect(external).toEqual([])
  })

  test("selects each of the seven from the list, opening their status card", async ({
    page,
  }) => {
    await openOffice(page)
    for (const name of SEVEN) {
      await member(page, name).click()
      await expect(card(page)).toHaveAttribute(
        "data-status-card",
        name.toLowerCase(),
      )
      await expect(card(page).getByRole("heading", { level: 2 })).toHaveText(
        name,
      )
      await expect(
        page.locator("p[aria-live='polite'].sr-only").first(),
      ).toContainText(`${name}:`)
    }
  })

  test("keyboard: arrow keys move through the team, Enter opens the card", async ({
    page,
  }) => {
    await openOffice(page)
    await member(page, "Scout").focus()
    for (const name of ["Quill", "Pixel", "Vera"]) {
      await page.keyboard.press("ArrowDown")
      await expect(member(page, name)).toBeFocused()
    }
    await page.keyboard.press("Enter")
    await expect(card(page)).toHaveAttribute("data-status-card", "vera")
    const outline = await page.evaluate(
      () => getComputedStyle(document.activeElement as Element).outlineStyle,
    )
    expect(outline).toBe("solid")
    // Escape closes the card.
    await page.keyboard.press("Escape")
    await expect(card(page)).toHaveCount(0)
  })

  test("clicking someone on the canvas selects them; empty floor closes the card", async ({
    page,
  }) => {
    await openOffice(page)
    await page.getByRole("radio", roomRadio("Pixel's office")).click()
    await waitForCameraSettled(page)
    const at = await bodyPoint(page, "Pixel")
    await page.mouse.click(at.x, at.y)
    await expect(card(page)).toHaveAttribute("data-status-card", "pixel")
    // A click on empty floor (the free area, clear of every panel) closes it.
    const view = (await officeView(page).boundingBox())!
    await page.mouse.click(view.x + view.width / 2, view.y + 72)
    await expect(card(page)).toHaveCount(0)
  })

  test("hovering someone shows a tooltip with their name and status", async ({
    page,
  }) => {
    await openOffice(page)
    await page.getByRole("radio", roomRadio("Scout's office")).click()
    await waitForCameraSettled(page)
    const at = await bodyPoint(page, "Scout")
    await page.mouse.move(at.x, at.y)
    const tip = officeView(page).locator("[data-office-tooltip]")
    await expect(tip).toContainText("Scout")
    await expect(tip).toContainText("Working")
    await expect(tip).toHaveCSS("opacity", "1")
    await page.mouse.move(5, 5)
    await expect(tip).toHaveCSS("opacity", "0")
  })

  test("the status card shows the same facts as the detail panel, with links", async ({
    page,
  }) => {
    await openOffice(page)
    await openDetails(page, "Vera")
    const panelTask = await page.locator("[data-status-message]").textContent()
    const panelLocation = await page.locator("[data-location]").textContent()
    // The drawer stands in for the card; closing it brings the card back.
    await expect(card(page)).toHaveCount(0)
    await closeDetails(page)
    await expect(card(page).locator("[data-card-right-now]")).toHaveText(
      panelTask!.replace("Simulated task: ", ""),
    )
    await expect(card(page).locator("[data-card-location]")).toHaveText(
      panelLocation ?? "",
    )
    await expect(
      card(page).getByRole("link", { name: /Approval inbox/ }),
    ).toHaveAttribute("href", "/approvals")
    await card(page)
      .getByRole("button", { name: /Close Vera's status card/ })
      .click()
    await expect(card(page)).toHaveCount(0)
    // Closing the card ends the selection: no drawer either.
    await expect(detailsPanel(page)).toHaveCount(0)
  })

  test("supports all five simulated states and records activity", async ({
    page,
  }) => {
    await openOffice(page)
    await openDetails(page, "Relay")
    for (const state of [
      "Idle",
      "Working",
      "Waiting for approval",
      "Completed",
      "Failed",
    ]) {
      await setDirectState(page, state)
      await expect(page.locator("[data-status-badge]")).toHaveText(state)
      // The team list agrees with the panel (the card hides behind the drawer).
      await expect(member(page, "Relay")).toContainText(state)
    }
    // The drawer stands in for the Activity panel: close it to read the feed.
    await closeDetails(page)
    await expect(page.locator("[data-activity-id]").first()).toContainText(
      "Relay is now failed",
    )
    await openDetails(page)
    await page.getByRole("button", { name: "Retry" }).click()
    await expect(page.locator("[data-status-badge]")).toHaveText("Working")
    await page.getByRole("button", { name: "Request approval" }).click()
    await expect(page.locator("[data-status-badge]")).toHaveText(
      "Waiting for approval",
    )
    await page.getByRole("button", { name: "Approve" }).click()
    await expect(page.locator("[data-status-badge]")).toHaveText("Completed")
  })

  test("room switcher frames every room, including the private offices", async ({
    page,
  }) => {
    await openOffice(page)
    const where = () =>
      nameplate(page, "Scout").evaluate(
        (el) => (el as HTMLElement).style.transform,
      )
    await waitForCameraSettled(page)
    const office = await where()
    for (const room of ROOM_VIEWS.slice(1)) {
      await page.getByRole("radio", roomRadio(room)).click()
      await expect(page.getByRole("radio", roomRadio(room))).toBeChecked()
      await waitForCameraSettled(page)
      expect(await where(), room).not.toBe(office)
    }
    await page.getByRole("radio", roomRadio("Entire office")).click()
    await waitForCameraSettled(page)
    expect(await where()).toBe(office)
  })

  test("zooms in whole steps and resets exactly", async ({ page }) => {
    await openOffice(page)
    await waitForCameraSettled(page)
    const gap = async () => {
      const a = (await nameplate(page, "Scout").boundingBox())!
      const b = (await nameplate(page, "Quill").boundingBox())!
      return Math.hypot(b.x - a.x, b.y - a.y)
    }
    const before = await gap()
    const spot = await nameplate(page, "Scout").evaluate(
      (el) => (el as HTMLElement).style.transform,
    )
    await page.getByRole("button", { name: "Zoom in" }).click()
    await waitForCameraSettled(page)
    const zoomed = await gap()
    // One whole step: from 1× to 2× doubles distances (2× to 3× is ×1.5).
    expect(zoomed / before).toBeGreaterThanOrEqual(1.49)
    await page.getByRole("button", { name: "Zoom out" }).click()
    await waitForCameraSettled(page)
    expect(await gap()).toBeCloseTo(before, 0)
    await page.getByRole("button", { name: "Zoom in" }).click()
    await page.getByRole("button", { name: "Reset view" }).click()
    await waitForCameraSettled(page)
    expect(
      await nameplate(page, "Scout").evaluate(
        (el) => (el as HTMLElement).style.transform,
      ),
    ).toBe(spot)
  })

  test("has no rotation controls (sprites have one viewing angle)", async ({
    page,
  }) => {
    await openOffice(page)
    await expect(page.getByRole("button", { name: /Rotate/ })).toHaveCount(0)
  })

  test("floor plan view shows every room and stays operable", async ({
    page,
  }) => {
    await openOffice(page)
    await page.getByRole("radio", { name: "Floor plan" }).click()
    await expect(officeView(page).getByTestId("office-canvas")).toHaveCount(0)
    for (const room of [
      "Scout's office",
      "Meeting Room",
      "Pantry",
      "Gaming & Rest Lounge",
      "Reception",
      "Ledger's office",
    ])
      await expect(
        page.getByRole("heading", { level: 3, name: new RegExp(`^${room}`) }),
      ).toBeVisible()
    await officeView(page)
      .getByRole("button", { name: /Ledger/ })
      .click()
    // The floor plan shows the same card, docked in the free area.
    await expect(card(page)).toHaveAttribute("data-status-card", "ledger")
    await page.getByRole("radio", { name: "Office", exact: true }).click()
    await expect(officeView(page).getByTestId("office-canvas")).toBeVisible()
  })

  test("light and dark themes both draw the office", async ({ page }) => {
    await openOffice(page, { theme: "light" })
    await expect(page.locator("html")).toHaveClass(/light/)
    await page.getByRole("radio", { name: "Dark theme" }).click()
    await expect(page.locator("html")).toHaveClass(/dark/)
    const before = await page.evaluate(
      () =>
        (window as unknown as { __deskverseOffice: { frames: number } })
          .__deskverseOffice.frames,
    )
    await page.getByRole("radio", { name: "Light theme" }).click()
    await expect(page.locator("html")).toHaveClass(/light/)
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __deskverseOffice: { frames: number } })
              .__deskverseOffice.frames,
        ),
      )
      .toBeGreaterThan(before)
  })
})
