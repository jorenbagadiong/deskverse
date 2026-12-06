import { test as base, expect, type Page } from "@playwright/test"

/** Known third-party noise that is not an app error. */
const IGNORED = [/GL Driver Message/, /GPU stall/]

/**
 * Per-test allowances for console errors a test deliberately provokes,
 * e.g. Chrome's "Failed to load resource: … 503" when a test takes the
 * database down on purpose. Each pattern applies only to the page it was
 * registered for, only in that test, and must actually occur.
 */
const allowances = new WeakMap<Page, { pattern: RegExp; seen: boolean }[]>()

export function allowConsoleError(page: Page, pattern: RegExp) {
  const list = allowances.get(page) ?? []
  list.push({ pattern, seen: false })
  allowances.set(page, list)
}

/**
 * `test` with extras:
 * - every test fails if the page logs an error or warning (hydration errors included)
 * - the office renderer's frame counter (window.__deskverseOffice.frames) lets
 *   tests verify on-demand rendering
 */
export const test = base.extend<{ consoleProblems: string[] }>({
  consoleProblems: [
    async ({ page }, use) => {
      const problems: string[] = []
      page.on("console", (message) => {
        if (!["error", "warning"].includes(message.type())) return
        const text = message.text()
        if (IGNORED.some((pattern) => pattern.test(text))) return
        const allowed = (allowances.get(page) ?? []).find(
          (a) => message.type() === "error" && a.pattern.test(text),
        )
        if (allowed) {
          allowed.seen = true
          return
        }
        problems.push(`${message.type()}: ${text.slice(0, 300)}`)
      })
      page.on("pageerror", (error) =>
        problems.push(`pageerror: ${error.message}`),
      )
      await use(problems)
      expect(problems, "console errors or warnings").toEqual([])
      const unused = (allowances.get(page) ?? []).filter((a) => !a.seen)
      expect(
        unused.map((a) => String(a.pattern)),
        "allowed console errors that never happened",
      ).toEqual([])
    },
    { auto: true },
  ],
})

export { expect }

export const officeView = (page: Page) =>
  page.getByRole("region", { name: "Office view" })

/** The office renderer's statistics, exposed for tests and measurements. */
type OfficeStats = { frames: number; drawMs: number[]; frameMs: number[] }

export async function openOffice(
  page: Page,
  {
    theme,
    roam = false,
    mode = "demo",
  }: {
    theme?: "light" | "dark"
    roam?: boolean
    /**
     * Live is the office's default when the database is reachable (DV-002C
     * Phase 2). The Demo-mode specs ask for Demo explicitly (?mode=demo), so
     * they never depend on what the test database holds.
     */
    mode?: "demo" | "live"
  } = {},
) {
  if (theme)
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme)
  await page.goto(mode === "demo" ? "/office?mode=demo" : "/office")
  await expect(officeView(page).getByTestId("office-canvas")).toBeVisible()
  await page.waitForFunction(
    () =>
      ((window as unknown as { __deskverseOffice?: OfficeStats })
        .__deskverseOffice?.frames ?? 0) > 0,
  )
  // The Team panel (with the switches) is a side panel, a collapsed strip
  // or a bottom sheet depending on the width (DV-002C Phase 3).
  await showTeam(page)
  // Free roam is on by default; most tests want everyone to stay put.
  if (!roam) {
    const roamSwitch = page.getByRole("switch", { name: /Free roam/ })
    if (await roamSwitch.isChecked()) await roamSwitch.click()
    await expect(roamSwitch).not.toBeChecked()
  }
  // Phones: put the Team sheet away again (the default view).
  const closeTeam = page.getByRole("button", { name: "Close Team" })
  if (await closeTeam.isVisible()) await closeTeam.click()
}

/**
 * Makes the Team list visible: expands the collapsed strip (768–1279 px) or
 * opens the Team bottom sheet (< 768 px). Wide screens show it already.
 */
export async function showTeam(page: Page) {
  const list = page.getByRole("radiogroup", { name: /Team/ })
  if (await list.isVisible()) return
  const expand = page.getByRole("button", { name: "Expand Team" })
  if (await expand.isVisible()) await expand.click()
  else
    await page
      .getByRole("navigation", { name: "Office panels" })
      .getByRole("button", { name: "Team" })
      .click()
  await expect(list).toBeVisible()
}

/** The detail drawer (or, on phones, the Details bottom sheet). */
export const detailsPanel = (page: Page) =>
  page.getByRole("complementary", { name: "Details" })

/**
 * Opens the detail drawer: selects `name` from the Team list (if given),
 * then presses More on the status card.
 */
export async function openDetails(page: Page, name?: string) {
  if (name) {
    await showTeam(page)
    await member(page, name).click()
  }
  if (await detailsPanel(page).isVisible()) return
  await officeView(page)
    .locator("[data-status-card]")
    .getByRole("button", { name: "More" })
    .click()
  await expect(detailsPanel(page)).toBeVisible()
}

/** Closes the drawer (Escape closes it before the card). */
export async function closeDetails(page: Page) {
  await page.keyboard.press("Escape")
  await expect(detailsPanel(page)).toHaveCount(0)
}

/** Frames the office renderer has drawn so far. */
export const frames = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __deskverseOffice?: OfficeStats })
        .__deskverseOffice?.frames ?? 0,
  )

export const officeStats = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __deskverseOffice: OfficeStats })
        .__deskverseOffice,
  )

/** Waits until the office stops drawing (camera tweens and walks finished). */
export async function waitForIdleScene(
  page: Page,
  quietMs = 800,
  timeoutMs = 15_000,
) {
  const start = Date.now()
  let last = await frames(page)
  while (Date.now() - start < timeoutMs) {
    await page.waitForTimeout(quietMs)
    const now = await frames(page)
    if (now === last) return
    last = now
  }
  throw new Error("office kept drawing")
}

/** The canvas nameplate of an employee (decorative, follows them). */
export const nameplate = (page: Page, name: string) =>
  officeView(page).locator(`[data-nameplate="${name.toLowerCase()}"]`)

/** An employee in the Team list (the keyboard way in). */
export const member = (page: Page, name: string) =>
  page
    .getByRole("radiogroup", { name: /Team/ })
    .getByRole("radio", { name: new RegExp(`^${name}`) })

/**
 * Waits until the camera stops moving, judged by the nameplates holding
 * still. Works even while typing loops keep the office animating.
 */
export async function waitForCameraSettled(page: Page, timeoutMs = 15_000) {
  const read = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("[data-nameplate]")]
        .map((el) => (el as HTMLElement).style.transform)
        .join("|"),
    )
  const start = Date.now()
  let last = await read()
  while (Date.now() - start < timeoutMs) {
    await page.waitForTimeout(400)
    const now = await read()
    if (now === last) return
    last = now
  }
  throw new Error("camera kept moving")
}

/** Screen point just above an employee's nameplate: their body on the canvas. */
export async function bodyPoint(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0))
  const box = await nameplate(page, name).boundingBox()
  if (!box) throw new Error(`${name}'s nameplate isn't positioned`)
  // The nameplate hangs 4px under the feet; the body is right above it.
  return { x: box.x + box.width / 2, y: box.y - 10 }
}

/**
 * Records every request that leaves this computer (anything but localhost,
 * 127.0.0.1, data: and blob:). Local-first: the office must make none.
 */
export function trackExternalRequests(page: Page) {
  const external: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.protocol === "data:" || url.protocol === "blob:") return
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      external.push(request.url())
  })
  return external
}

/** Removes hover/focus styling from overlays before pixel comparisons. */
export async function clearInteractionState(page: Page) {
  await page.mouse.move(2, 2)
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  )
}

export async function setDirectState(page: Page, label: string) {
  await page
    .getByRole("radiogroup", { name: "Set state directly" })
    .getByRole("radio", { name: label })
    .click()
}

export const SEVEN = [
  "Scout",
  "Quill",
  "Pixel",
  "Vera",
  "Tempo",
  "Relay",
  "Ledger",
] as const
/** Accessible names of the room view buttons. */
export const ROOM_VIEWS = [
  "Entire office",
  "Operations",
  "Pantry",
  "Gaming & Rest Lounge",
  "Meeting Room",
  "Reception",
  "Scout's office",
  "Quill's office",
  "Pixel's office",
  "Vera's office",
  "Tempo's office",
  "Relay's office",
  "Ledger's office",
] as const

export async function noHorizontalOverflow(page: Page) {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  )
}
