import { describe, expect, it } from "vitest"

import {
  ownerVideoProblems,
  AI_LABEL_TEXT,
  HIGGSFIELD_FORMAT,
  buildHiggsfieldPlan,
} from "@/lib/quill/higgsfield"
import type { QuillScene, QuillScriptDocument } from "@/lib/quill/types"
import { higgsfieldProblems } from "@/server/quill/validate"

const scene = (
  id: string,
  kind: QuillScene["kind"],
  caption: string,
  durationMs = 5000,
): QuillScene => ({
  id,
  kind,
  durationMs,
  narration: `${caption}.`,
  caption,
  subtext: null,
  visual: "",
  claims: [],
  notes: [],
})

const SCENES = [
  scene("scene-1", "hook", "Meet the Sink Strainer"),
  scene("scene-2", "benefit", "Material: silicone"),
  scene("scene-3", "benefit", "Diameter: 11 cm", 4400),
  scene("scene-4", "call-to-action", "Check the product details"),
]

const docWith = (plan = buildHiggsfieldPlan("Sink Strainer", SCENES)) =>
  ({
    productName: "Sink Strainer",
    scenes: SCENES,
    higgsfield: plan,
  }) as unknown as QuillScriptDocument

describe("Higgsfield shot list", () => {
  it("has one 9:16 shot per scene that follows the script", () => {
    const plan = buildHiggsfieldPlan("Sink Strainer", SCENES)
    expect(plan.format).toBe(HIGGSFIELD_FORMAT)
    expect(plan.aspectRatio).toBe("9:16")
    expect(plan.shots.map((s) => s.sceneId)).toEqual(SCENES.map((s) => s.id))
    expect(plan.shots.map((s) => s.caption)).toEqual(
      SCENES.map((s) => s.caption),
    )
    expect(plan.shots[2].durationSeconds).toBe(4)
    expect(plan.totalSeconds).toBe(19)
    expect(plan.shots[2].prompt).toContain('"Diameter: 11 cm"')
    for (const s of plan.shots) {
      expect(s.prompt).toMatch(/match the reference photo/)
      expect(s.camera).toBeTruthy()
    }
    expect(plan.avoid).toMatch(/faces/)
    expect(plan.style).toMatch(/no on-screen text/)
  })

  it("puts #ad, the AI label and hashtags in the post caption", () => {
    const plan = buildHiggsfieldPlan("Sink Strainer", SCENES, {
      hashtags: ["#homefinds", "#homefinds", " "],
    })
    expect(plan.postCaption).toContain("#ad —")
    expect(plan.postCaption).toContain(AI_LABEL_TEXT)
    expect(plan.hashtags).toEqual(["#homefinds"])
  })

  it("passes validation and catches drift from the script", () => {
    expect(higgsfieldProblems(docWith())).toEqual([])
    const plan = buildHiggsfieldPlan("Sink Strainer", SCENES)
    const drifted = {
      ...plan,
      shots: plan.shots.map((s, i) =>
        i === 1
          ? {
              ...s,
              caption: "Best strainer ever",
              prompt: "I tested it, guaranteed to work",
            }
          : s,
      ),
      postCaption: "Buy now",
    }
    const problems = higgsfieldProblems(docWith(drifted))
    expect(problems.join(" ")).toMatch(/doesn't match its script scene/)
    expect(problems.join(" ")).toMatch(/personal experience|guarantee/)
    expect(problems.join(" ")).toMatch(/#ad/)
    expect(problems.join(" ")).toMatch(/Made with AI/)
    expect(
      higgsfieldProblems(docWith({ ...plan, shots: plan.shots.slice(1) })),
    ).toContain("The Higgsfield shot list needs exactly one shot per scene.")
  })
})

describe("the owner's Higgsfield video", () => {
  it("accepts vertical 9:16 videos of 5–90 seconds", () => {
    expect(
      ownerVideoProblems({ width: 1080, height: 1920, durationMs: 25_000 }),
    ).toEqual([])
    expect(
      ownerVideoProblems({ width: 720, height: 1280, durationMs: 5_000 }),
    ).toEqual([])
  })
  it("explains what to fix", () => {
    expect(
      ownerVideoProblems({ width: 1920, height: 1080, durationMs: 20_000 })[0],
    ).toMatch(/not vertical 9:16/)
    expect(
      ownerVideoProblems({ width: 1080, height: 1920, durationMs: 3_000 })[0],
    ).toMatch(/at least 5 s/)
    expect(
      ownerVideoProblems({ width: 1080, height: 1920, durationMs: 120_000 })[0],
    ).toMatch(/90 s or less/)
  })
})
