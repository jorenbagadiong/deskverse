/**
 * The full-screen office's overlay panels (DV-002C Phase 3): which layout a
 * width gets, which panels start open, what the owner chose this session,
 * and the camera's follow target. Pure and unit-tested
 * (tests/office-panels.test.ts).
 */
import { OFFICE_EMPLOYEE_IDS, type OfficeEmployeeId } from "@/config/office"

import type { Handoff } from "./office-simulation"

/**
 * - wide (≥ 1280 px): Team and Activity as side panels, expanded;
 * - medium (768–1279 px): side panels, collapsed (portrait strip, icon);
 * - narrow (< 768 px): no side panels; bottom tabs open bottom sheets.
 */
export type PanelLayout = "wide" | "medium" | "narrow"

export const WIDE_MIN = 1280
export const MEDIUM_MIN = 768

export function layoutFor(width: number): PanelLayout {
  if (width >= WIDE_MIN) return "wide"
  if (width >= MEDIUM_MIN) return "medium"
  return "narrow"
}

export type PanelState = "expanded" | "collapsed" | "hidden"

export function defaultPanels(width: number): {
  layout: PanelLayout
  team: PanelState
  activity: PanelState
} {
  const layout = layoutFor(width)
  if (layout === "wide")
    return { layout, team: "expanded", activity: "expanded" }
  if (layout === "medium")
    return { layout, team: "collapsed", activity: "collapsed" }
  return { layout, team: "hidden", activity: "hidden" }
}

/** The owner's own expand / collapse choices, remembered for the session. */
export type PanelChoices = { team?: boolean; activity?: boolean }

/** Defaults by width, overridden by the owner's choices (side layouts only). */
export function panelsFor(width: number, choices: PanelChoices) {
  const base = defaultPanels(width)
  if (base.layout === "narrow") return base
  const pick = (choice: boolean | undefined, fallback: PanelState) =>
    choice === undefined ? fallback : choice ? "expanded" : "collapsed"
  return {
    layout: base.layout,
    team: pick(choices.team, base.team),
    activity: pick(choices.activity, base.activity),
  }
}

export const PANEL_STORAGE_KEY = "deskverse.office.panels"

/** Reads stored choices; anything unexpected (or no storage) means none. */
export function parseChoices(raw: string | null): PanelChoices {
  if (!raw) return {}
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== "object") return {}
    const v = value as Record<string, unknown>
    return {
      ...(typeof v.team === "boolean" ? { team: v.team } : {}),
      ...(typeof v.activity === "boolean" ? { activity: v.activity } : {}),
    }
  } catch {
    return {}
  }
}

export function loadChoices(): PanelChoices {
  try {
    return parseChoices(window.sessionStorage.getItem(PANEL_STORAGE_KEY))
  } catch {
    return {}
  }
}

export function saveChoices(choices: PanelChoices) {
  try {
    window.sessionStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify(choices))
  } catch {
    // Private mode or storage off: remembered in memory only.
  }
}

/**
 * Who the camera follows on its own: nobody unless "Follow handoffs" is on.
 * Then the first colleague on a handoff walk (or waiting at the door), but
 * never when someone is selected (the selection is followed already).
 */
export function followTarget(input: {
  follow: boolean
  selectedId: OfficeEmployeeId | null
  handoffs: Partial<Record<OfficeEmployeeId, Handoff>>
}): OfficeEmployeeId | null {
  if (!input.follow || input.selectedId) return null
  return (
    OFFICE_EMPLOYEE_IDS.find((id) => {
      const phase = input.handoffs[id]?.phase
      return phase === "out" || phase === "at-door"
    }) ?? null
  )
}
