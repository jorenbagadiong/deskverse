import type { QuillScene } from "@/lib/quill/types"

/**
 * Higgsfield shot list (Higgsfield workflow, step 3). Client-safe, pure.
 *
 * Quill writes one shot prompt per script scene. The owner pastes them
 * into Higgsfield by hand (no API link), makes the clips, and uploads the
 * finished MP4. Pixel then adds the subtitles, the #ad disclosure and the
 * AI-generated label, so the prompts ask for no on-screen text.
 *
 * The prompts follow TikTok's rules for AI-made content: show the real
 * product as it is (start from the owner's own product photo), no faces
 * or likeness of real people, no fake endorsements, and no results,
 * sizes, colours or performance the script doesn't state.
 */

export const HIGGSFIELD_FORMAT = "higgsfield-shots/1"

export interface HiggsfieldShot {
  /** The Quill scene this shot belongs to ("scene-1"…). */
  sceneId: string
  order: number
  /** Target clip length; Higgsfield clips are usually 3–10 s. */
  durationSeconds: number
  prompt: string
  camera: string
  /** The scene's voiceover line (record it, or let Pixel show it as subtitles). */
  voiceover: string
  /** The subtitle Pixel will overlay. */
  caption: string
}

export interface HiggsfieldPlan {
  format: typeof HIGGSFIELD_FORMAT
  aspectRatio: "9:16"
  totalSeconds: number
  /** Paste into Higgsfield's style or settings box once per video. */
  style: string
  /** Paste into the negative prompt box (or add to each prompt). */
  avoid: string
  shots: HiggsfieldShot[]
  /** Starting post caption; the owner edits it in Relay. */
  postCaption: string
  hashtags: string[]
  ownerSteps: string[]
}

export const HIGGSFIELD_STYLE =
  "Vertical 9:16 short video, bright natural daylight, clean and tidy Filipino home or kitchen, realistic product footage, smooth slow camera moves, no on-screen text."

export const HIGGSFIELD_AVOID =
  "people's faces, celebrities or any real person's likeness, hands that look fake, on-screen text, captions, logos or watermarks, a different product, changed size, colour or shape, fake before/after results, price tags, star ratings"

export const DEFAULT_HASHTAGS = [
  "#ad",
  "#homefinds",
  "#kitchenfinds",
  "#homehacks",
  "#affordablefinds",
] as const

export const AI_LABEL_TEXT = "Made with AI"

export const POST_DISCLOSURE =
  "#ad — I may earn a commission when you purchase through my link."

const CAMERA: Record<string, string> = {
  hook: "Slow push-in on the product, eye level.",
  "call-to-action": "Gentle orbit around the product, ending centred.",
}
const BENEFIT_CAMERAS = [
  "Close-up, slow pan across the product.",
  "Top-down shot, steady.",
  "Medium shot, slow dolly to the side.",
  "Macro close-up of the detail, shallow depth of field.",
  "Static shot, product in use on the counter.",
]

const lower = (s: string) => s.replace(/[.!?]+$/, "").trim()

function promptFor(scene: QuillScene, productName: string, index: number) {
  if (scene.kind === "hook")
    return `Hero shot of the ${productName} (match the reference photo exactly) standing on a clean kitchen counter in a bright home. The product is the clear focus. Leave empty space at the top and bottom for subtitles.`
  if (scene.kind === "call-to-action")
    return `Final hero shot of the ${productName} (match the reference photo exactly) on a tidy surface, softly lit, product centred and still for the last second. Leave empty space at the top and bottom for subtitles.`
  const feature = lower(scene.caption)
  return `Show the ${productName} (match the reference photo exactly) in a home setting, focusing on this point only: "${feature}". Show nothing the point doesn't say. Shot ${index + 1}.`
}

export function buildHiggsfieldPlan(
  productName: string,
  scenes: readonly QuillScene[],
  { hashtags = DEFAULT_HASHTAGS }: { hashtags?: readonly string[] } = {},
): HiggsfieldPlan {
  let benefit = 0
  const shots = scenes.map((scene, i) => {
    const camera =
      CAMERA[scene.kind] ?? BENEFIT_CAMERAS[benefit++ % BENEFIT_CAMERAS.length]
    return {
      sceneId: scene.id,
      order: i + 1,
      durationSeconds: Math.max(3, Math.round(scene.durationMs / 1000)),
      prompt: promptFor(scene, productName, i),
      camera,
      voiceover: scene.narration,
      caption: scene.caption,
    }
  })
  const hook = scenes.find((s) => s.kind === "hook")
  const tags = [...new Set(hashtags.map((t) => t.trim()).filter(Boolean))]
  const postCaption = [
    hook?.narration ?? `Meet the ${productName}.`,
    "",
    POST_DISCLOSURE,
    `${AI_LABEL_TEXT}.`,
    "",
    tags.join(" "),
  ].join("\n")
  return {
    format: HIGGSFIELD_FORMAT,
    aspectRatio: "9:16",
    totalSeconds: shots.reduce((n, s) => n + s.durationSeconds, 0),
    style: HIGGSFIELD_STYLE,
    avoid: HIGGSFIELD_AVOID,
    shots,
    postCaption,
    hashtags: tags,
    ownerSteps: [
      "In Higgsfield, choose image-to-video and upload the product's own photo as the reference for every shot.",
      "Set the aspect ratio to 9:16. Paste the style once, and the avoid list into the negative prompt.",
      "Make one clip per shot, in order, with the camera move and length shown.",
      "Check each clip: the product must look the same as the real one (size, colour, shape). Remake any clip that changes it.",
      "Join the clips into one MP4 (Higgsfield's editor or any editor), without text or captions.",
      "Upload the MP4 to Deskverse. Pixel adds the subtitles, #ad and the AI-generated label.",
    ],
  }
}
