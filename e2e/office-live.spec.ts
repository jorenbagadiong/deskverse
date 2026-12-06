import {
  allowConsoleError,
  expect,
  frames,
  member,
  officeView,
  openDetails,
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
  await openDetails(page, "Quill")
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

// ── DV-002C Phase 2 fixes ────────────────────────────────────────────────────

type Box = { x: number; y: number; width: number; height: number }
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height

/** Visible nameplates and drawn plaques, in page coordinates. */
async function labelBoxes(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const canvas = document
      .querySelector("[data-testid=office-canvas]")!
      .getBoundingClientRect()
    const plates = [...document.querySelectorAll("[data-nameplate]")]
      .filter((el) => getComputedStyle(el).opacity === "1")
      .map((el) => {
        const r = el.getBoundingClientRect()
        return {
          id: (el as HTMLElement).dataset.nameplate!,
          box: { x: r.x, y: r.y, width: r.width, height: r.height },
        }
      })
    const stats = (
      window as unknown as {
        __deskverseOffice: {
          plaques: {
            id: string
            rect: { x: number; y: number; w: number; h: number }
          }[]
        }
      }
    ).__deskverseOffice
    const plaques = stats.plaques.map((p) => ({
      id: p.id,
      box: {
        x: canvas.x + p.rect.x,
        y: canvas.y + p.rect.y,
        width: p.rect.w,
        height: p.rect.h,
      },
    }))
    return { plates, plaques }
  })
}

function expectNoLabelOverlap(boxes: Awaited<ReturnType<typeof labelBoxes>>) {
  const { plates, plaques } = boxes
  expect(plates.length).toBeGreaterThan(0)
  expect(plaques.length).toBeGreaterThan(0)
  const clashes: string[] = []
  for (let i = 0; i < plates.length; i++) {
    for (let j = i + 1; j < plates.length; j++)
      if (overlap(plates[i].box, plates[j].box))
        clashes.push(`${plates[i].id} × ${plates[j].id}`)
    for (const p of plaques)
      if (overlap(plates[i].box, p.box))
        clashes.push(`${plates[i].id} × ${p.id}`)
  }
  expect(clashes).toEqual([])
}

const officeZoom = (page: import("@playwright/test").Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __deskverseOffice: { zoom: number } })
        .__deskverseOffice.zoom,
  )

test.describe("labels, wheel, heading and roles", () => {
  test("nameplates never cover each other or a room plaque, even in a crowd", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await openOffice(page)
    await waitForIdleScene(page)
    // At 1× the whole office is in view and the room signs stay hidden.
    expect(await officeZoom(page)).toBe(1)
    expect((await labelBoxes(page)).plaques).toEqual([])
    // From 2× they show (drawn over everything), never under a nameplate.
    await page.getByRole("button", { name: "Zoom in" }).click()
    await expect.poll(() => officeZoom(page)).toBe(2)
    await waitForIdleScene(page)
    expectNoLabelOverlap(await labelBoxes(page))
    // A crowd at the pantry (moves are instant under reduced motion).
    for (const name of ["Quill", "Vera", "Tempo"]) {
      await openDetails(page, name)
      await page.getByRole("button", { name: "Visit the pantry" }).click()
    }
    // Escape closes the drawer, then the card.
    await page.keyboard.press("Escape")
    await page.keyboard.press("Escape")
    // Frame the pantry crowd at 2× or more, where the signs show.
    await page.getByRole("radio", { name: "Pantry", exact: true }).click()
    await waitForIdleScene(page)
    expect(await officeZoom(page)).toBeGreaterThanOrEqual(2)
    expectNoLabelOverlap(await labelBoxes(page))
  })

  test("on /office a plain wheel zooms in whole steps; Ctrl + wheel too", async ({
    page,
  }) => {
    // Still poses, so the scene goes quiet and the camera snaps.
    await page.emulateMedia({ reducedMotion: "reduce" })
    await openOffice(page)
    await waitForIdleScene(page)
    const box = (await officeView(page)
      .getByTestId("office-canvas")
      .boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const zoom = await officeZoom(page)
    // Plain wheel: the page has nothing to scroll, so the office zooms.
    await page.mouse.wheel(0, -120)
    await expect.poll(() => officeZoom(page)).toBe(zoom + 1)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await page.mouse.wheel(0, 120)
    await expect.poll(() => officeZoom(page)).toBe(zoom)
    // Ctrl + wheel (and pinch, which arrives as Ctrl + wheel) as well.
    await page.keyboard.down("Control")
    await page.mouse.wheel(0, -120)
    await page.keyboard.up("Control")
    await expect.poll(() => officeZoom(page)).toBe(zoom + 1)
    expect(Number.isInteger(await officeZoom(page))).toBe(true)
    // The zoom buttons still work.
    await page.getByRole("button", { name: "Zoom out" }).click()
    await expect.poll(() => officeZoom(page)).toBe(zoom)
    // A wheel over a panel never reaches the canvas.
    const team = (await page
      .getByRole("complementary", { name: "Team" })
      .boundingBox())!
    await page.mouse.move(team.x + team.width / 2, team.y + 40)
    await page.mouse.wheel(0, -120)
    await page.waitForTimeout(300)
    expect(await officeZoom(page)).toBe(zoom)
  })

  test("other pages still scroll normally", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 })
    await page.goto("/brand")
    await page.mouse.move(640, 400)
    await page.mouse.wheel(0, 600)
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(0)
  })

  test("the team heading says Team; roles aren't repeated", async ({
    page,
  }) => {
    await openOffice(page)
    await expect(
      page.getByRole("heading", { name: "Team", exact: true }),
    ).toBeVisible()
    await expect(page.getByText("Operations Room")).toHaveCount(0)
    await member(page, "Pixel").click()
    const card = officeView(page).locator("[data-status-card]")
    await expect(card.locator("[data-card-role]")).toHaveText("Video Creator")
    await openDetails(page)
    await expect(page.locator("[data-panel-role]")).toHaveText("Video Creator")
    await page.keyboard.press("Escape")
    await member(page, "Scout").click()
    await expect(card.locator("[data-card-role]")).toHaveText(
      "Research Agent · Research",
    )
  })
})

/** A live response with the worker offline (everyone idle). */
function offlineState() {
  const employees = Object.fromEntries(
    ["scout", "quill", "pixel", "vera", "tempo", "relay", "ledger"].map(
      (id) => [
        id,
        {
          status: "idle",
          rightNow: "Worker offline: nothing to resume",
          ticket: null,
          progress: null,
          needsYou: null,
          recent: [],
          links: [],
          destination: "desk",
          eventKey: "",
        },
      ],
    ),
  )
  return {
    generatedAt: new Date().toISOString(),
    worker: { online: false },
    inbox: { pending: 0 },
    employees,
  }
}

test("the worker-offline notice is a pill under the top bar that expands", async ({
  page,
}) => {
  await page.route(ENDPOINT, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(offlineState()),
    }),
  )
  for (const size of [
    { width: 375, height: 667 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(size)
    await openOffice(page, { mode: "live" })
    const banner = officeView(page).locator("[data-worker-offline]")
    const pill = banner.getByRole("button", { name: "Worker offline" })
    const details = banner.locator("#worker-offline-details")
    await expect(pill).toBeVisible()
    await expect(details).toBeHidden()
    expect((await pill.boundingBox())!.height).toBeLessThanOrEqual(28)
    await pill.click()
    await expect(pill).toHaveAttribute("aria-expanded", "true")
    await expect(details).toBeVisible()
    await expect(details).toContainText("yarn worker:start")
    await pill.click()
    await expect(details).toBeHidden()
  }
})

test("worker offline: a break the owner starts still happens across polls", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  let polls = 0
  await page.route(ENDPOINT, (route) => {
    polls++
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(offlineState()),
    })
  })
  await openOffice(page, { mode: "live" })
  await expect(officeView(page).locator("[data-worker-offline]")).toBeVisible()
  await openDetails(page, "Pixel")
  await page.getByRole("button", { name: "Visit the pantry" }).click()
  const location = page.locator("[data-location]")
  await expect(location).toHaveText("Pantry · coffee island")
  const before = polls
  await expect
    .poll(() => polls, { timeout: 20_000 })
    .toBeGreaterThan(before + 1)
  // Two more polls later, Pixel is still on the break.
  await expect(location).toHaveText("Pantry · coffee island")
})
