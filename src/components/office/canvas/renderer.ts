/**
 * The office renderer (DV-002C): a small Canvas 2D engine. React owns state
 * and panels; this only draws.
 *
 * - The floor and all furniture are drawn once (1×) into a static layer,
 *   redrawn only when the theme changes; zoom just rescales it.
 * - Each frame draws the static layer, then characters and monitors in depth
 *   order. Furniture in front of a character is repainted only inside that
 *   character's silhouette, so glass never doubles up.
 * - Frames are drawn on demand: while someone walks, the camera eases or an
 *   animation loop is due. Idle with reduced motion draws nothing. Hidden
 *   tabs draw nothing.
 */
import type { EmployeeStatus } from "@/config/employee-status"
import {
  officeEmployees,
  privateRoomBounds,
  type OfficeEmployeeId,
  type ViewMode,
} from "@/config/office"
import {
  clampCamera,
  easeCamera,
  focusCamera,
  followCamera,
  frameView,
  NO_INSETS,
  pan,
  pixelRatio,
  sameCamera,
  sameInsets,
  screenToWorld,
  worldToScreen,
  zoomStep,
  type Camera,
  type Insets,
} from "@/lib/office-art/camera"
import {
  badgeGrid,
  bubbleGrid,
  droppedFolderGrid,
  monitorItem,
  monitorState,
  ringGrid,
  type BubbleKind,
} from "@/lib/office-art/dynamic"
import {
  depthOf,
  project,
  rectsOverlap,
  sortByDepth,
  WORLD,
  type Rect,
} from "@/lib/office-art/iso"
import { worldPalette, type Theme } from "@/lib/office-art/palette"
import {
  buildFloor,
  buildItems,
  buildPlaques,
  type ArtItem,
} from "@/lib/office-art/scene"
import {
  estimateNameplate,
  hiddenPlaques,
  layoutNameplates,
  plaquesVisibleAt,
  nameplateRect,
  type Rect as LabelRect,
} from "@/lib/office-labels"
import type { LiveStore } from "@/lib/office-live"
import { characterLook, stepMovement, type Progress } from "@/lib/office-motion"
import { activityOf, type Movement } from "@/lib/office-movement"
import type { FolderDrop, Habit } from "@/lib/office-simulation"
import {
  ANCHOR,
  characterFrame,
  FPS,
  FRAME_H,
  FRAME_W,
} from "@/lib/office-sprites/character"
import { characterPalette } from "@/lib/office-sprites/palette"
import { toRgba, type Grid, type Palette } from "@/lib/office-sprites/raster"

export type RendererState = {
  statuses: Record<OfficeEmployeeId, EmployeeStatus>
  movement: Record<OfficeEmployeeId, Movement>
  /** When each status last changed (performance.now() ms). */
  statusChangedAt: Record<OfficeEmployeeId, number>
  selectedId: OfficeEmployeeId | null
  hoveredId: OfficeEmployeeId | null
  view: ViewMode
  reducedMotion: boolean
  /** Pending approvals shown on the reception inbox badge. */
  inboxCount: number
  /** Live mode: who waits for the owner ("!") or an earlier step (padlock). */
  waitingFor: Partial<Record<OfficeEmployeeId, "you" | "blocked">>
  /** Idle habits in progress (a stretch, a wave). */
  habits: Partial<Record<OfficeEmployeeId, Habit>>
  /** Folders landing on desks (handoffs while the sender was busy). */
  drops: FolderDrop[]
  /** Follow handoffs: the colleague the camera glides after, or null. */
  follow: OfficeEmployeeId | null
}

export type PersonOnScreen = {
  /** Feet position and head top, in CSS pixels relative to the canvas. */
  x: number
  y: number
  top: number
  visible: boolean
}

export type FrameInfo = {
  width: number
  height: number
  zoom: number
  people: Record<OfficeEmployeeId, PersonOnScreen>
  /** Where each visible nameplate goes (CSS px, top-left), nudged apart. */
  labels: Partial<Record<OfficeEmployeeId, LabelRect>>
  /** Space the overlay panels take on each side (CSS px). */
  insets: Insets
}

export type RendererCallbacks = {
  onArrive: (id: OfficeEmployeeId, routeId: number) => void
  onFrame: (info: FrameInfo) => void
}

export type RendererStats = {
  frames: number
  /** Draw time (ms) of recent frames. */
  drawMs: number[]
  /** Interval between recent frames (ms). */
  frameMs: number[]
  /** Current whole-number zoom (for tests). */
  zoom: number
  /** Plaques drawn in the last frame, in CSS px (for tests). */
  plaques: { id: string; rect: LabelRect }[]
  /** Camera centre in world px (for tests: follow moves it, nothing else). */
  camera: { cx: number; cy: number }
  /** Folder drops drawn in the last frame (for tests). */
  drops: number
}

const STATS_WINDOW = 240
/** How long a dropped folder stays on a desk (seconds). */
const DROP_SECONDS = 1.6

function toCanvas(grid: Grid, palette: Palette) {
  const canvas = document.createElement("canvas")
  canvas.width = grid.w
  canvas.height = grid.h
  const ctx = canvas.getContext("2d")!
  ctx.putImageData(
    new ImageData(
      toRgba(grid, palette) as Uint8ClampedArray<ArrayBuffer>,
      grid.w,
      grid.h,
    ),
    0,
    0,
  )
  return canvas
}

type CachedItem = ArtItem & { canvas: HTMLCanvasElement }

/** Deterministic per-employee phase so loops don't run in lockstep. */
const PHASE: Record<string, number> = Object.fromEntries(
  officeEmployees.map((e, i) => [e.id, (i * 0.37) % 1]),
)

export class OfficeRenderer {
  readonly stats: RendererStats = {
    frames: 0,
    drawMs: [],
    frameMs: [],
    zoom: 1,
    plaques: [],
    camera: { cx: 0, cy: 0 },
    drops: 0,
  }

  private readonly ctx: CanvasRenderingContext2D
  private width = 1
  private height = 1
  private ratio = 1
  private theme: Theme = "light"
  private staticLayer: HTMLCanvasElement | null = null
  private items: CachedItem[] = []
  private plaques: CachedItem[] = []
  /** Measured nameplate sizes (CSS px); estimated until measured. */
  private labelSizes: Partial<
    Record<OfficeEmployeeId, { w: number; h: number }>
  > = {}
  private readonly spriteCache = new Map<string, HTMLCanvasElement>()
  private readonly dynamicCache = new Map<string, CachedItem>()
  private readonly smallCache = new Map<string, HTMLCanvasElement>()
  private readonly scratch: HTMLCanvasElement
  private readonly progress: Progress = new Map()
  private state: RendererState | null = null
  private camera: Camera = {
    cx: WORLD.width / 2,
    cy: WORLD.height / 2,
    zoom: 1,
  }
  private goal: Camera | null = null
  /** Space taken by overlay panels; the camera works in the free area. */
  private insets: Insets = NO_INSETS
  /** The owner zoomed or panned by hand: panel changes don't reframe. */
  private manual = false
  /** The camera before Follow handoffs took over (restored afterwards). */
  private beforeFollow: Camera | null = null
  private following: OfficeEmployeeId | null = null
  /** When each folder drop was first drawn (performance.now()). */
  private readonly dropStart = new Map<number, number>()
  private raf = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastTime = 0
  private destroyed = false
  private readonly clockStart = performance.now()
  private readonly onVisibility = () => {
    if (!document.hidden) this.invalidate()
  }

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly live: LiveStore,
    private readonly callbacks: RendererCallbacks,
  ) {
    this.ctx = canvas.getContext("2d", { alpha: true })!
    this.scratch = document.createElement("canvas")
    this.scratch.width = FRAME_W
    this.scratch.height = FRAME_H
    document.addEventListener("visibilitychange", this.onVisibility)
  }

  destroy() {
    this.destroyed = true
    cancelAnimationFrame(this.raf)
    if (this.timer) clearTimeout(this.timer)
    document.removeEventListener("visibilitychange", this.onVisibility)
    this.spriteCache.clear()
    this.dynamicCache.clear()
    this.smallCache.clear()
    this.items = []
    this.plaques = []
    this.staticLayer = null
  }

  /** The DOM nameplates' real sizes, for the label layout. */
  setLabelSizes(
    sizes: Partial<Record<OfficeEmployeeId, { w: number; h: number }>>,
  ) {
    this.labelSizes = sizes
    this.invalidate()
  }

  // ── Setup ───────────────────────────────────────────────────────────────

  setTheme(theme: Theme) {
    if (this.staticLayer && theme === this.theme) return
    this.theme = theme
    const palette = worldPalette(theme)
    const layer = document.createElement("canvas")
    layer.width = WORLD.width
    layer.height = WORLD.height
    const ctx = layer.getContext("2d")!
    ctx.drawImage(toCanvas(buildFloor(), palette), 0, 0)
    this.items = sortByDepth(buildItems()).map((item) => ({
      ...item,
      canvas: toCanvas(item.grid, palette),
    }))
    for (const item of this.items)
      ctx.drawImage(item.canvas, item.rect.x, item.rect.y)
    // Plaques are drawn per frame, so one can step aside for a nameplate.
    this.plaques = buildPlaques().map((item) => ({
      ...item,
      canvas: toCanvas(item.grid, palette),
    }))
    this.staticLayer = layer
    this.dynamicCache.clear()
    this.smallCache.clear()
    this.invalidate()
  }

  resize(width: number, height: number, dpr: number) {
    const ratio = pixelRatio(dpr)
    if (width === this.width && height === this.height && ratio === this.ratio)
      return
    const firstSize = this.width <= 1
    this.width = Math.max(1, Math.round(width))
    this.height = Math.max(1, Math.round(height))
    this.ratio = ratio
    this.canvas.width = this.width * ratio
    this.canvas.height = this.height * ratio
    // Reframe for the new size (fullscreen, rotation, window resize).
    const goal = this.targetCamera()
    if (firstSize || !this.goal) this.camera = goal
    this.camera = clampCamera(
      { ...this.camera, zoom: goal.zoom },
      this.width,
      this.height,
      this.insets,
    )
    this.goal = goal
    this.invalidate()
  }

  update(state: RendererState) {
    const previous = this.state
    this.state = state
    const viewChanged = !previous || previous.view !== state.view
    const selectionChanged =
      !previous || previous.selectedId !== state.selectedId
    if (viewChanged || selectionChanged) {
      this.manual = false
      this.goal = this.targetCamera()
    }
    // Follow handoffs: remember the camera, glide after the walker, and
    // go back when the handoff is over. Off (null): the camera never moves
    // on its own.
    if (state.follow !== this.following) {
      if (state.follow && !this.following)
        this.beforeFollow = this.goal ?? this.camera
      if (!state.follow && this.beforeFollow) {
        this.goal = this.beforeFollow
        this.beforeFollow = null
      }
      this.following = state.follow
    }
    this.invalidate()
  }

  /** The overlay panels moved: frame within the new free area. */
  setInsets(insets: Insets) {
    if (sameInsets(insets, this.insets)) return
    this.insets = insets
    // Keep a hand-placed camera where it is (clamped); otherwise reframe.
    if (this.manual)
      this.camera = clampCamera(this.camera, this.width, this.height, insets)
    else this.goal = this.targetCamera()
    this.invalidate()
  }

  // ── Camera API ──────────────────────────────────────────────────────────

  private targetCamera(): Camera {
    const view = this.state?.view ?? "office"
    const id = this.state?.selectedId
    const e = id ? this.live.get(id) : undefined
    if (e) {
      const [wx, wy] = project(e.x, 0, e.z)
      return focusCamera(view, this.width, this.height, [wx, wy], this.insets)
    }
    return frameView(view, this.width, this.height, this.insets)
  }

  /** One whole zoom step, keeping the point under the pointer still. */
  zoom(direction: 1 | -1, anchor?: [number, number]) {
    this.camera = zoomStep(
      this.camera,
      direction,
      this.width,
      this.height,
      anchor,
      this.insets,
    )
    this.goal = null
    this.manual = true
    this.invalidate()
  }

  /** Back to the current view's framing (or the selected employee), exactly. */
  reset() {
    this.manual = false
    this.goal = this.targetCamera()
    this.invalidate()
  }

  panBy(dx: number, dy: number) {
    this.camera = pan(this.camera, dx, dy, this.width, this.height, this.insets)
    this.goal = null
    this.manual = true
    this.invalidate()
  }

  get zoomLevel() {
    return (this.goal ?? this.camera).zoom
  }

  // ── Picking ─────────────────────────────────────────────────────────────

  /** The employee under a screen point (CSS pixels), front-most first. */
  hitTest(sx: number, sy: number): OfficeEmployeeId | null {
    const [wx, wy] = screenToWorld(this.camera, this.width, this.height, sx, sy)
    const people = sortByDepth(
      officeEmployees.flatMap((e) => {
        const p = this.live.get(e.id)
        return p ? [{ id: e.id, depth: depthOf(p.x, p.z), p }] : []
      }),
    ).reverse()
    for (const { id, p } of people) {
      const [ax, ay] = project(p.x, 0, p.z)
      if (wx >= ax - 8 && wx <= ax + 8 && wy >= ay - 27 && wy <= ay + 1)
        return id
    }
    return null
  }

  // ── Frame loop ──────────────────────────────────────────────────────────

  invalidate() {
    if (this.destroyed || this.raf || document.hidden) return
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.raf = requestAnimationFrame((t) => this.frame(t))
  }

  private frame(now: number) {
    this.raf = 0
    if (this.destroyed || !this.state || !this.staticLayer) return
    const dt = this.lastTime ? Math.min(0.1, (now - this.lastTime) / 1000) : 0
    if (this.lastTime) {
      this.stats.frameMs.push(now - this.lastTime)
      if (this.stats.frameMs.length > STATS_WINDOW) this.stats.frameMs.shift()
    }
    this.lastTime = now
    const state = this.state

    // 1. Walks advance; arrivals go back to the reducer.
    const { arrivals, busy } = stepMovement(
      state.movement,
      this.live,
      this.progress,
      dt,
      state.reducedMotion,
    )
    for (const [id, routeId] of arrivals) this.callbacks.onArrive(id, routeId)

    // 2. Camera: follow a selected walker, ease toward the goal.
    const followed = state.selectedId
      ? this.live.get(state.selectedId)
      : undefined
    if (followed?.moving) this.goal = this.targetCamera()
    else if (state.follow) {
      const walker = this.live.get(state.follow)
      if (walker) {
        const [wx, wy] = project(walker.x, 0, walker.z)
        const goal = followCamera(
          this.goal ?? this.camera,
          [wx, wy],
          this.width,
          this.height,
          this.insets,
        )
        if (!sameCamera(goal, this.goal ?? this.camera)) this.goal = goal
      }
    }
    let cameraMoving = false
    if (this.goal) {
      // Ease toward the clamped goal, so the camera can always reach it (an
      // unreachable goal would keep the frame loop running forever).
      const goal = clampCamera(this.goal, this.width, this.height, this.insets)
      this.camera = clampCamera(
        easeCamera(this.camera, goal, dt, state.reducedMotion),
        this.width,
        this.height,
        this.insets,
      )
      cameraMoving = !sameCamera(this.camera, goal)
      if (!cameraMoving) this.goal = null
    }

    // 3. Draw.
    const started = performance.now()
    const { looping, dropping } = this.draw(state, now)
    this.stats.frames++
    this.stats.drawMs.push(performance.now() - started)
    if (this.stats.drawMs.length > STATS_WINDOW) this.stats.drawMs.shift()

    // 4. Schedule: continuous while things move, timed for sprite loops.
    if (busy || cameraMoving || dropping) {
      this.raf = requestAnimationFrame((t) => this.frame(t))
    } else if (looping && !state.reducedMotion) {
      this.lastTime = 0
      this.timer = setTimeout(() => {
        this.timer = null
        this.invalidate()
      }, 1000 / FPS.type)
    } else {
      this.lastTime = 0
    }
  }

  private sprite(id: OfficeEmployeeId, key: string, make: () => Grid) {
    const cacheKey = `${id}|${key}`
    let canvas = this.spriteCache.get(cacheKey)
    if (!canvas) {
      canvas = toCanvas(make(), characterPalette(id))
      this.spriteCache.set(cacheKey, canvas)
    }
    return canvas
  }

  private small(key: string, make: () => Grid) {
    let canvas = this.smallCache.get(key)
    if (!canvas) {
      canvas = toCanvas(make(), worldPalette(this.theme))
      this.smallCache.set(key, canvas)
    }
    return canvas
  }

  private dynamic(key: string, make: () => ArtItem) {
    let item = this.dynamicCache.get(key)
    if (!item) {
      const art = make()
      item = { ...art, canvas: toCanvas(art.grid, worldPalette(this.theme)) }
      this.dynamicCache.set(key, item)
    }
    return item
  }

  /** Draws one frame; reports looping sprites and folders still landing. */
  private draw(
    state: RendererState,
    now: number,
  ): { looping: boolean; dropping: boolean } {
    const { ctx } = this
    const scale = this.camera.zoom * this.ratio
    const tx = Math.round(
      (this.width * this.ratio) / 2 - this.camera.cx * scale,
    )
    const ty = Math.round(
      (this.height * this.ratio) / 2 - this.camera.cy * scale,
    )
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    ctx.imageSmoothingEnabled = false
    ctx.setTransform(scale, 0, 0, scale, tx, ty)
    ctx.drawImage(this.staticLayer!, 0, 0)

    const time = (now - this.clockStart) / 1000
    let looping = false
    type Dyn = {
      depth: number
      id: string
      draw: () => void
    }
    const dyn: Dyn[] = []
    const people: FrameInfo["people"] = {} as FrameInfo["people"]
    const bubbles: { canvas: HTMLCanvasElement; x: number; y: number }[] = []

    for (const e of officeEmployees) {
      const p = this.live.get(e.id)
      if (!p) continue
      const movement = state.movement[e.id]
      const activity = p.moving ? "walking" : activityOf(movement)
      const status = state.statuses[e.id]
      const view = characterLook({
        look: e.look,
        status,
        activity,
        heading: p.heading,
        stride: p.stride,
        time,
        sinceStatus: (now - (state.statusChangedAt[e.id] ?? -1e9)) / 1000,
        phase: PHASE[e.id],
        reducedMotion: state.reducedMotion,
        // Handoff walks (Live) carry the folder on the way out.
        carrying:
          movement.kind === "walking" && movement.destination === "handoff",
        waitingFor: state.waitingFor[e.id] ?? null,
        habit: state.habits[e.id]?.kind ?? null,
      })
      looping ||= view.looping || view.bubble === "working"
      const [ax, ay] = project(p.x, 0, p.z)
      const sx = Math.round(ax - ANCHOR.x)
      const sy = Math.round(ay - ANCHOR.y)
      const key = `${view.dir}|${view.anim}|${view.frame}|${view.face.eyes}|${view.face.mouth}`
      const canvas = this.sprite(e.id, key, () =>
        characterFrame(e.look, {
          dir: view.dir,
          anim: view.anim,
          frame: view.frame,
          face: view.face,
        }),
      )
      const depth = depthOf(p.x, p.z)
      const ring =
        state.selectedId === e.id
          ? "selected"
          : state.hoveredId === e.id
            ? "hovered"
            : null
      if (ring) {
        const ringCanvas = this.small(`ring:${ring}`, () => ringGrid(ring))
        dyn.push({
          depth: depth - 0.001,
          id: `ring:${e.id}`,
          draw: () =>
            ctx.drawImage(ringCanvas, Math.round(ax - 15), Math.round(ay - 6)),
        })
      }
      const spriteRect: Rect = { x: sx, y: sy, w: FRAME_W, h: FRAME_H }
      dyn.push({
        depth,
        id: e.id,
        draw: () => this.drawOccluded(canvas, spriteRect, depth),
      })
      if (view.bubble) {
        const bubble: BubbleKind = view.bubble
        const frame =
          bubble === "working" || bubble === "waiting" || bubble === "sleep"
            ? view.bubbleFrame
            : 0
        bubbles.push({
          canvas: this.small(`bubble:${bubble}:${frame}`, () =>
            bubbleGrid(bubble, frame),
          ),
          x: Math.round(ax - 6),
          y: sy - 10 + (view.anim === "celebrate" ? -3 : 0),
        })
      }
      // Desk monitors (status-colored).
      const atDesk = activity === "at-desk"
      const ms = monitorState(status, atDesk)
      const pulse = (state.reducedMotion ? 1 : Math.floor(time * 2) % 2) as
        0 | 1
      if (ms === "error" && !state.reducedMotion) looping = true
      const monitor = this.dynamic(
        `monitor:${e.id}:${ms}:${ms === "error" ? pulse : 1}`,
        () => monitorItem(e.id, ms, ms === "error" ? pulse : 1),
      )
      dyn.push({
        depth: monitor.depth,
        id: monitor.id,
        draw: () =>
          ctx.drawImage(monitor.canvas, monitor.rect.x, monitor.rect.y),
      })
      const [csx, csy] = worldToScreen(
        this.camera,
        this.width,
        this.height,
        ax,
        ay,
      )
      const [, topY] = worldToScreen(
        this.camera,
        this.width,
        this.height,
        ax,
        sy + 4,
      )
      people[e.id] = {
        x: csx,
        y: csy,
        top: topY,
        visible:
          csx > -40 &&
          csx < this.width + 40 &&
          csy > -40 &&
          csy < this.height + 80,
      }
    }

    // Nameplates: nudged apart where they'd overlap; plaques under one hide.
    const labels = layoutNameplates(
      officeEmployees
        .filter((e) => people[e.id]?.visible)
        .map((e) => ({
          id: e.id,
          rect: nameplateRect(
            people[e.id].x,
            people[e.id].y,
            this.labelSizes[e.id] ?? estimateNameplate(e.name),
          ),
        })),
    )
    const z = this.camera.zoom
    const plaqueRects = this.plaques.map((p) => {
      const [x, y] = worldToScreen(
        this.camera,
        this.width,
        this.height,
        p.rect.x,
        p.rect.y,
      )
      return { id: p.id, rect: { x, y, w: p.rect.w * z, h: p.rect.h * z } }
    })
    // Room signs are drawn last, over furniture, sprites and bubbles, so
    // nothing covers them; only from 2× (at 1× they'd crowd the office), and
    // not where a nameplate or a status bubble would end up underneath.
    const bubbleRects = bubbles.map((b) => {
      const [x, y] = worldToScreen(
        this.camera,
        this.width,
        this.height,
        b.x,
        b.y,
      )
      return { x, y, w: b.canvas.width * z, h: b.canvas.height * z }
    })
    const hidden = plaquesVisibleAt(z)
      ? hiddenPlaques(plaqueRects, [...Object.values(labels), ...bubbleRects])
      : new Set(plaqueRects.map((p) => p.id))
    this.stats.plaques = plaqueRects.filter((p) => !hidden.has(p.id))
    this.stats.zoom = z
    const signs = this.plaques.filter((plaque) => !hidden.has(plaque.id))

    // Folders landing on desks (the sender was busy): a short drop and pop.
    let dropping = false
    let drawnDrops = 0
    const live = new Set(state.drops.map((d) => d.seq))
    for (const seq of this.dropStart.keys())
      if (!live.has(seq)) this.dropStart.delete(seq)
    for (const drop of state.drops) {
      if (!this.dropStart.has(drop.seq)) this.dropStart.set(drop.seq, now)
      const age = (now - this.dropStart.get(drop.seq)!) / 1000
      if (age > DROP_SECONDS) continue
      dropping = true
      drawnDrops++
      const [dx, dz, dy] =
        drop.to === "inbox"
          ? [24.6, 11.5, 1.0]
          : (() => {
              const { x0, z0 } = privateRoomBounds(drop.to)
              return [x0 + 3.0, z0 + 2.6, 0.85] as const
            })()
      const [fx, fy] = project(dx, dy, dz)
      const fall = Math.min(1, age / 0.35)
      const bounce = age > 0.35 ? Math.sin(((age - 0.35) / 0.5) * Math.PI) : 0
      const lift = (1 - fall) * 26 + Math.max(0, bounce) * 4
      const folder = this.small("drop-folder", droppedFolderGrid)
      dyn.push({
        depth: depthOf(dx, dz, 2),
        id: `drop:${drop.seq}`,
        draw: () =>
          ctx.drawImage(
            folder,
            Math.round(fx - folder.width / 2),
            Math.round(fy - folder.height - lift),
          ),
      })
    }
    this.stats.drops = drawnDrops

    // Reception inbox badge.
    const badge = this.small(`badge:${state.inboxCount}`, () =>
      badgeGrid(state.inboxCount),
    )
    const [bx, by] = project(25.0, 1.45, 11.5)
    dyn.push({
      depth: depthOf(25.4, 11.5, 0.5),
      id: "badge",
      draw: () =>
        ctx.drawImage(
          badge,
          Math.round(bx - badge.width / 2),
          Math.round(by - badge.height),
        ),
    })

    for (const d of sortByDepth(dyn)) d.draw()
    for (const b of bubbles) ctx.drawImage(b.canvas, b.x, b.y)
    for (const sign of signs)
      ctx.drawImage(sign.canvas, sign.rect.x, sign.rect.y)

    this.callbacks.onFrame({
      width: this.width,
      height: this.height,
      zoom: this.camera.zoom,
      people,
      labels,
      insets: this.insets,
    })
    this.stats.camera = { cx: this.camera.cx, cy: this.camera.cy }
    return { looping, dropping }
  }

  /**
   * Draws a sprite with the furniture in front of it repainted inside its
   * silhouette only ("source-atop"), so nobody walks over a desk.
   */
  private drawOccluded(canvas: HTMLCanvasElement, rect: Rect, depth: number) {
    const occluders = this.items.filter(
      (item) => item.depth > depth && rectsOverlap(item.rect, rect),
    )
    if (occluders.length === 0) {
      this.ctx.drawImage(canvas, rect.x, rect.y)
      return
    }
    const s = this.scratch.getContext("2d")!
    s.globalCompositeOperation = "source-over"
    s.clearRect(0, 0, FRAME_W, FRAME_H)
    s.drawImage(canvas, 0, 0)
    s.globalCompositeOperation = "source-atop"
    for (const item of occluders)
      s.drawImage(item.canvas, item.rect.x - rect.x, item.rect.y - rect.y)
    s.globalCompositeOperation = "source-over"
    this.ctx.drawImage(this.scratch, rect.x, rect.y)
  }
}
