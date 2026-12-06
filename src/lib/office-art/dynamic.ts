/**
 * Art that changes at runtime: desk monitors (status colors), status
 * bubbles, the selection ring and the reception inbox badge. Pure grids,
 * cached by the renderer per key.
 */
import type { EmployeeStatus } from "@/config/employee-status"
import { privateRoomBounds, type OfficeEmployeeId } from "@/config/office"

import { createGrid, outline, set, type Grid } from "../office-sprites/raster"

import { drawText } from "./font"
import { depthOf, footprintRect } from "./iso"
import { Painter } from "./painter"
import { C, GLOW, type ColorName } from "./palette"
import type { ArtItem } from "./scene"

export type MonitorState = "off" | "on" | "error" | "done" | "waiting"

export function monitorState(
  status: EmployeeStatus,
  atDesk: boolean,
): MonitorState {
  if (status === "failed") return "error"
  if (!atDesk) return "off"
  if (status === "working") return "on"
  if (status === "completed") return "done"
  if (status === "waiting") return "waiting"
  return "off"
}

const MONITOR_COLOR: Record<Exclude<MonitorState, "on">, ColorName> = {
  off: "screenOff",
  error: "red",
  done: "green",
  waiting: "amber",
}

/**
 * Desk monitor(s): seen from behind (they face their owner), so status shows
 * as a colored light strip along the top and a halo above. Pixel has two.
 */
export function monitorItem(
  owner: OfficeEmployeeId,
  state: MonitorState,
  pulse: 0 | 1,
): ArtItem {
  const { x0, z0 } = privateRoomBounds(owner)
  const x = x0 + 3.3
  const z = z0 + 1.6
  const rect = footprintRect(x - 0.2, z - 0.2, 0.6, 2.2, 2.0)
  const p = new Painter(rect)
  const color = C[state === "on" ? GLOW[owner] : MONITOR_COLOR[state]]
  const screens = owner === "pixel" ? [z + 0.1, z + 0.95] : [z + 0.35]
  const width = owner === "pixel" ? 0.85 : 1.1
  for (const sz of screens) {
    p.box(x + 0.02, sz + width / 2 - 0.08, 0.12, 0.16, 0.75, 0.12, [
      C.metalT,
      C.metalL,
      C.metalR,
    ])
    p.box(x, sz, 0.1, width, 0.87, 0.6, [C.darkT, C.darkL, C.darkR])
    p.box(x - 0.01, sz - 0.01, 0.12, width + 0.02, 1.43, 0.05, [
      color,
      color,
      color,
    ])
    // Errors pulse: the light strip grows a red cap every other frame.
    if (state === "error" && pulse === 1)
      p.box(x - 0.01, sz + 0.1, 0.12, width - 0.2, 1.48, 0.05, [
        color,
        color,
        color,
      ])
  }
  outline(p.g, C.outline)
  return {
    id: `monitor:${owner}`,
    depth: depthOf(x + 0.05, z + 1.0, 0.01),
    rect,
    grid: p.g,
  }
}

export type BubbleKind =
  | "working"
  | "waiting"
  | "completed"
  | "failed"
  | "sleep"
  /** Live: the owner is needed ("!" on amber). */
  | "attention"
  /** Live: blocked by an earlier step (a padlock). */
  | "blocked"

/** What a waiting employee waits for (Live): the owner, or an earlier step. */
export type WaitingFor = "you" | "blocked" | null

/**
 * The bubble over someone's head. Needs-you and blocked differ by shape, not
 * just color: "!" for the owner, a padlock for an earlier step.
 */
export function bubbleFor(
  status: EmployeeStatus,
  sleeping: boolean,
  waitingFor: WaitingFor | boolean = null,
): BubbleKind | null {
  if (sleeping) return "sleep"
  const waits = waitingFor === true ? "you" : waitingFor || null
  if (waits && status !== "failed")
    return waits === "blocked" ? "blocked" : "attention"
  if (status === "idle") return null
  return status
}

const BUBBLE_FILL: Record<BubbleKind, ColorName> = {
  working: "plaque",
  waiting: "amber",
  completed: "green",
  failed: "red",
  sleep: "plaque",
  attention: "amber",
  blocked: "plaque",
}

/** A small speech bubble with a glyph (never color alone). 13×13. */
export function bubbleGrid(kind: BubbleKind, frame: number): Grid {
  const w = 13
  const h = 13
  const g = createGrid(w, h)
  const fill = C[BUBBLE_FILL[kind]]
  for (let y = 1; y < 10; y++)
    for (let x = 1; x < w - 1; x++) {
      const corner = (y === 1 || y === 9) && (x === 1 || x === w - 2)
      if (!corner) set(g, x, y, fill)
    }
  // Tail.
  set(g, 5, 10, fill)
  set(g, 6, 10, fill)
  set(g, 6, 11, fill)
  const ink =
    kind === "working" || kind === "sleep" || kind === "blocked"
      ? C.text
      : C.paper
  switch (kind) {
    case "working":
      // Typing dots, one lit per frame.
      for (let i = 0; i < 3; i++) {
        const lit = frame % 3 === i
        set(g, 3 + i * 3, 5, lit ? ink : C.plaqueEdge)
        set(g, 4 + i * 3, 5, lit ? ink : C.plaqueEdge)
      }
      break
    case "waiting":
      // Hourglass.
      for (const [x, y] of [
        [4, 3],
        [5, 3],
        [6, 3],
        [7, 3],
        [8, 3],
        [5, 4],
        [7, 4],
        [6, 5],
        [5, 6],
        [7, 6],
        [4, 7],
        [5, 7],
        [6, 7],
        [7, 7],
        [8, 7],
      ])
        set(g, x, y, ink)
      set(g, 6, 4, ink)
      set(g, 6, frame % 2 ? 6 : 4, ink)
      break
    case "completed":
      for (const [x, y] of [
        [3, 5],
        [4, 6],
        [5, 7],
        [6, 6],
        [7, 5],
        [8, 4],
        [9, 3],
      ])
        set(g, x, y, ink)
      break
    case "failed":
    case "attention":
      for (let y = 3; y <= 6; y++) {
        set(g, 6, y, ink)
        set(g, 5, y, ink)
      }
      set(g, 5, 8, ink)
      set(g, 6, 8, ink)
      break
    case "sleep":
      drawText(g, "Z", 3 + (frame % 2), 3, ink)
      break
    case "blocked":
      // A padlock: a shackle arch over a solid body with a keyhole.
      for (const [x, y] of [
        [5, 2],
        [6, 2],
        [7, 2],
        [4, 3],
        [8, 3],
        [4, 4],
        [8, 4],
      ])
        set(g, x, y, ink)
      for (let y = 5; y <= 8; y++)
        for (let x = 3; x <= 9; x++)
          set(g, x, y, x === 6 && (y === 6 || y === 7) ? fill : ink)
      break
  }
  outline(g, C.outline)
  return g
}

/** Selection / hover ring on the floor under someone. */
export function ringGrid(kind: "selected" | "hovered"): Grid {
  const w = 30
  const h = 12
  const g = createGrid(w, h)
  const index = kind === "selected" ? C.glowTeal : C.plaque
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = ((x - 14.5) / 14) ** 2 + ((y - 5.5) / 5.2) ** 2
      if (v <= 1 && v >= (kind === "selected" ? 0.62 : 0.75))
        set(g, x, y, index)
    }
  return g
}

/** The reception inbox count badge (pending approvals). */
export function badgeGrid(count: number): Grid {
  const text = count > 9 ? "9!" : String(count)
  const w = text.length * 4 + 5
  const g = createGrid(w, 10)
  for (let y = 0; y < 10; y++)
    for (let x = 0; x < w; x++) {
      const corner = (y === 0 || y === 9) && (x === 0 || x === w - 1)
      if (!corner) set(g, x, y, count > 0 ? C.red : C.screenOff)
    }
  drawText(g, text, 3, 2, C.paper)
  outline(g, C.outline)
  return g
}

/**
 * The folder that lands on a receiver's desk when the sender was too busy to
 * walk it over (Live handoffs, DV-002C Phase 3). 11×9, outlined.
 */
export function droppedFolderGrid(): Grid {
  const w = 11
  const h = 9
  const g = createGrid(w, h)
  for (let y = 2; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++)
      set(g, x, y, y === 3 ? C.paper : y >= h - 3 ? C.boxL : C.glowGold)
  // Tab and a sheet of paper.
  for (let x = 1; x <= 4; x++) set(g, x, 1, C.glowGold)
  for (let x = 5; x <= 8; x++) set(g, x, 1, C.paper)
  outline(g, C.outline)
  return g
}
