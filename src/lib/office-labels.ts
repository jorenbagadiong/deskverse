/**
 * Labels over the office canvas (DV-002C Phase 2 fixes): employee nameplates
 * (DOM) and room plaques (canvas) must never cover each other.
 *
 * - Nameplates that overlap are nudged apart vertically (`layoutNameplates`).
 * - Plaques sit on the back wall of their room, where no resting spot's
 *   nameplate reaches (chosen in office-art/scene.ts, checked in tests). The
 *   renderer draws them last (nothing covers them), only from 2× zoom, and
 *   hides any plaque a nameplate or a status bubble overlaps for that frame
 *   (`hiddenPlaques`).
 *
 * Pure and unit-tested (tests/office-labels.test.ts). Rectangles are in one
 * coordinate space: CSS pixels at runtime, world pixels (zoom 1) in tests.
 */

export type Rect = { x: number; y: number; w: number; h: number }

/**
 * A nameplate's size before the DOM has measured it (10 px semibold text,
 * 6 px padding each side, a 16 px line plus the ring). Slightly generous, so
 * placement checks err on the safe side.
 */
export const NAMEPLATE = { charW: 6.5, padX: 14, h: 18, gap: 4 } as const

export const estimateNameplate = (name: string) => ({
  w: name.length * NAMEPLATE.charW + NAMEPLATE.padX,
  h: NAMEPLATE.h,
})

/** A nameplate hangs centered, `gap` px under the feet. */
export function nameplateRect(
  feetX: number,
  feetY: number,
  size: { w: number; h: number },
): Rect {
  return {
    x: feetX - size.w / 2,
    y: feetY + NAMEPLATE.gap,
    w: size.w,
    h: size.h,
  }
}

export const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** Vertical space left between nudged nameplates. */
export const LABEL_SPACING = 1

/**
 * Nudges overlapping nameplates apart, vertically only: in top-to-bottom
 * order, a label that overlaps one already placed moves down just below it.
 * Deterministic (ties broken by id); x never changes.
 */
export function layoutNameplates<Id extends string>(
  labels: { id: Id; rect: Rect }[],
): Record<Id, Rect> {
  const order = [...labels].sort(
    (a, b) =>
      a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : 1),
  )
  const placed: { id: Id; rect: Rect }[] = []
  for (const label of order) {
    const rect = { ...label.rect }
    // Each move goes below one placed label; there are finitely many.
    for (
      let moved = true, guard = 0;
      moved && guard <= placed.length;
      guard++
    ) {
      moved = false
      for (const other of placed)
        if (overlaps(rect, other.rect)) {
          rect.y = other.rect.y + other.rect.h + LABEL_SPACING
          moved = true
        }
    }
    placed.push({ id: label.id, rect })
  }
  return Object.fromEntries(placed.map((p) => [p.id, p.rect])) as Record<
    Id,
    Rect
  >
}

/**
 * Room signs show from 2× zoom up; at 1× the whole office is in view and
 * the signs would only crowd it.
 */
export const PLAQUE_MIN_ZOOM = 2
export const plaquesVisibleAt = (zoom: number) => zoom >= PLAQUE_MIN_ZOOM

/**
 * Plaques that something overlaps right now (a nameplate, or a status
 * bubble a sign must never hide): hidden for this frame.
 */
export function hiddenPlaques(
  plaques: { id: string; rect: Rect }[],
  nameplates: Rect[],
): Set<string> {
  return new Set(
    plaques
      .filter((p) => nameplates.some((n) => overlaps(p.rect, n)))
      .map((p) => p.id),
  )
}
