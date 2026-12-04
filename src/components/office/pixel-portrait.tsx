import { getOfficeEmployee, type OfficeEmployeeId } from "@/config/office"
import {
  characterFrame,
  expressionFor,
  FRAME_W,
} from "@/lib/office-sprites/character"
import { characterPalette } from "@/lib/office-sprites/palette"
import { toRgba } from "@/lib/office-sprites/raster"

/** Head-and-shoulders crop of the idle, front-facing frame. */
const CROP = { x: 4, y: 3, w: 20, h: 22 }

const cache = new Map<
  string,
  { x: number; y: number; w: number; fill: string }[]
>()

/** Horizontal runs of same-colored pixels: few SVG rects, crisp at any size. */
function runs(id: OfficeEmployeeId) {
  const hit = cache.get(id)
  if (hit) return hit
  const employee = getOfficeEmployee(id)
  const grid = characterFrame(employee.look, {
    dir: "SE",
    anim: "idle",
    frame: 0,
    face: expressionFor("idle", employee.look),
  })
  const rgba = toRgba(grid, characterPalette(id))
  const out: { x: number; y: number; w: number; fill: string }[] = []
  for (let y = CROP.y; y < CROP.y + CROP.h; y++) {
    let x = CROP.x
    while (x < CROP.x + CROP.w) {
      const i = (y * FRAME_W + x) * 4
      if (rgba[i + 3] < 200) {
        x++
        continue
      }
      const fill = `#${[rgba[i], rgba[i + 1], rgba[i + 2]]
        .map((v) => v.toString(16).padStart(2, "0"))
        .join("")}`
      let end = x + 1
      while (end < CROP.x + CROP.w) {
        const j = (y * FRAME_W + end) * 4
        if (
          rgba[j + 3] < 200 ||
          rgba[j] !== rgba[i] ||
          rgba[j + 1] !== rgba[i + 1] ||
          rgba[j + 2] !== rgba[i + 2]
        )
          break
        end++
      }
      out.push({ x: x - CROP.x, y: y - CROP.y, w: end - x, fill })
      x = end
    }
  }
  cache.set(id, out)
  return out
}

/**
 * An employee's pixel portrait, drawn from the same sprite layers as the
 * office (no image files). Decorative: the name is always next to it.
 */
export function PixelPortrait({
  id,
  className,
}: {
  id: OfficeEmployeeId
  className?: string
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${CROP.w} ${CROP.h}`}
      shapeRendering="crispEdges"
      className={className}
    >
      {runs(id).map((r, i) => (
        <rect key={i} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />
      ))}
    </svg>
  )
}
