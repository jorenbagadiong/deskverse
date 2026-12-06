/**
 * Per-frame motion for the canvas office, as pure functions:
 * - `stepMovement` advances walks along their routes and writes live
 *   positions (no React state per frame), reporting arrivals once;
 * - `characterLook` picks the sprite animation, frame, facing, face and
 *   status bubble from status, activity and time.
 * Tested in tests/office-motion.test.ts.
 */
import type { EmployeeStatus } from "@/config/employee-status"
import {
  officeEmployees,
  type CharacterLook,
  type OfficeEmployeeId,
} from "@/config/office"

import {
  bubbleFor,
  type BubbleKind,
  type WaitingFor,
} from "./office-art/dynamic"
import { entryFor, type LiveStore } from "./office-live"
import type { Activity, Movement } from "./office-movement"
import {
  getNode,
  positionAt,
  segmentEdge,
  WALK_SPEED,
} from "./office-navigation"
import {
  dirFromHeading,
  expressionFor,
  FPS,
  FRAMES,
  type Anim,
  type Dir,
  type Face,
} from "./office-sprites/character"

/** Shortest signed rotation between two angles, in (-π, π]. */
export function shortestAngle(from: number, to: number) {
  let d = (to - from) % (Math.PI * 2)
  if (d > Math.PI) d -= Math.PI * 2
  if (d <= -Math.PI) d += Math.PI * 2
  return d
}

const TURN_RATE = 12

export type Progress = Map<
  OfficeEmployeeId,
  { routeId: number; distance: number; arrived: boolean }
>

/**
 * Advances every walker by `dt` seconds (all the way under reduced motion)
 * and writes positions into the live store. Returns arrivals (each reported
 * once per route) and whether anything is still moving or turning.
 */
export function stepMovement(
  movement: Record<OfficeEmployeeId, Movement>,
  store: LiveStore,
  progress: Progress,
  dt: number,
  reducedMotion: boolean,
): { arrivals: [OfficeEmployeeId, number][]; busy: boolean } {
  const arrivals: [OfficeEmployeeId, number][] = []
  let busy = false
  for (const { id } of officeEmployees) {
    const m = movement[id]
    const prev = store.get(id) ?? entryFor(m)
    if (m.kind === "walking") {
      let p = progress.get(id)
      if (!p || p.routeId !== m.routeId) {
        p = { routeId: m.routeId, distance: 0, arrived: false }
        progress.set(id, p)
      }
      const before = p.distance
      p.distance = reducedMotion
        ? m.route.total
        : Math.min(m.route.total, before + WALK_SPEED * dt)
      const sample = positionAt(m.route, p.distance)
      const turn = shortestAngle(prev.heading, sample.heading)
      store.set(id, {
        x: sample.position[0],
        y: sample.position[1],
        z: sample.position[2],
        heading: reducedMotion
          ? sample.heading
          : prev.heading + turn * (1 - Math.exp(-TURN_RATE * dt)),
        moving: !sample.done,
        stride: prev.stride + (p.distance - before),
        node: sample.done ? m.target : null,
        edge: segmentEdge(m.route, sample.segment),
      })
      if (sample.done && !p.arrived) {
        p.arrived = true
        arrivals.push([id, m.routeId])
      }
      if (!sample.done) busy = true
      continue
    }
    progress.delete(id)
    const base = entryFor(m)
    // Turn smoothly to the spot's facing (toward the desk, the counter…).
    const goal =
      m.kind === "at" && getNode(m.node).heading !== undefined
        ? base.heading
        : prev.heading
    const turn = shortestAngle(prev.heading, goal)
    const heading =
      reducedMotion || Math.abs(turn) < 0.002
        ? goal
        : prev.heading + turn * (1 - Math.exp(-TURN_RATE * dt))
    if (heading !== goal) busy = true
    store.set(id, { ...base, heading, stride: prev.stride })
  }
  return { arrivals, busy }
}

/** Tiles walked per full walk cycle (8 frames): feet keep pace with the floor. */
export const STRIDE = 0.9

export type CharacterView = {
  anim: Anim
  frame: number
  dir: Dir
  face: Face
  bubble: BubbleKind | null
  bubbleFrame: number
  /** Whether frames change over time (needs scheduled redraws). */
  looping: boolean
}

/** Seconds a completion is celebrated before settling down. */
export const CELEBRATE_SECONDS = 3

export function animFor(
  status: EmployeeStatus,
  activity: Activity,
  sinceStatus: number,
  options: {
    carrying?: boolean
    reducedMotion?: boolean
    /** An idle habit in progress (Phase 3): a stretch or a wave. */
    habit?: "stretch" | "wave" | null
  } = {},
): Anim {
  const idle = status === "idle" || status === "completed"
  switch (activity) {
    case "walking":
      // Live handoffs: the folder is carried on the way out.
      return options.carrying && !options.reducedMotion ? "carry" : "walk"
    case "at-desk":
      if (status === "working") return "type"
      if (status === "waiting") return "wave"
      if (status === "failed") return "slump"
      if (status === "completed" && sinceStatus < CELEBRATE_SECONDS)
        // Reduced motion skips the celebration; the face and bubble still say it.
        return options.reducedMotion ? "sit" : "celebrate"
      if (idle && options.habit === "stretch") return "stretch"
      if (idle && options.habit === "wave") return "sitwave"
      return "sit"
    case "resting":
      return "sleep"
    case "gaming":
    case "meeting":
      return "sit"
    case "coffee-break":
      if (status === "waiting") return "wave"
      if (status === "failed") return "slump"
      return "drink"
    case "window":
      if (status === "waiting") return "wave"
      if (status === "failed") return "slump"
      return "look"
    case "napping":
      return status === "waiting" ? "wave" : "nap"
    case "chatting":
      if (status === "waiting") return "wave"
      if (status === "failed") return "slump"
      return options.habit === "wave" ? "wave" : "idle"
    default:
      // Standing about: pantry, window, water cooler, a chat, the inbox.
      if (status === "waiting") return "wave"
      if (status === "failed") return "slump"
      return "idle"
  }
}

/** Frame shown under reduced motion: the most readable pose, held still. */
const STILL_FRAME: Record<Anim, number> = {
  idle: 0,
  walk: 0,
  type: 0,
  sit: 0,
  wave: 0,
  celebrate: 2,
  slump: 2,
  sleep: 0,
  carry: 0,
  drink: 0,
  stretch: 2,
  look: 0,
  nap: 0,
  sitwave: 0,
}

export function characterLook(input: {
  look: CharacterLook
  status: EmployeeStatus
  activity: Activity
  heading: number
  stride: number
  /** Seconds since start (shared clock) and since the last status change. */
  time: number
  sinceStatus: number
  /** Per-employee phase so loops don't play in lockstep. */
  phase: number
  reducedMotion: boolean
  /** Live: carrying finished work to the next office. */
  carrying?: boolean
  /** An idle habit in progress (stretch, wave). */
  habit?: "stretch" | "wave" | null
  /**
   * Live: waiting for the owner (worried face, "!" bubble) or blocked by an
   * earlier step (padlock bubble).
   */
  waitingFor?: WaitingFor
}): CharacterView {
  const anim = animFor(input.status, input.activity, input.sinceStatus, {
    carrying: input.carrying,
    reducedMotion: input.reducedMotion,
    habit: input.habit,
  })
  const still = input.reducedMotion
  const frame =
    anim === "walk" || anim === "carry"
      ? Math.floor((input.stride / STRIDE) * FRAMES[anim]) % FRAMES[anim]
      : still
        ? STILL_FRAME[anim]
        : Math.floor((input.time + input.phase) * FPS[anim]) % FRAMES[anim]
  const face: Face =
    anim === "sleep" || anim === "nap"
      ? { eyes: "closed", mouth: "flat" }
      : input.waitingFor === "you"
        ? { eyes: "worried", mouth: "o" }
        : expressionFor(input.status, input.look)
  const bubble = bubbleFor(
    input.status,
    anim === "sleep" || anim === "nap",
    input.waitingFor ?? null,
  )
  return {
    anim,
    frame,
    dir: dirFromHeading(input.heading),
    face,
    bubble,
    bubbleFrame: still ? 0 : Math.floor(input.time * 3) % 3,
    looping: !still && anim !== "walk" && anim !== "carry",
  }
}
