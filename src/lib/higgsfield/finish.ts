import { AI_LABEL_TEXT, POST_DISCLOSURE } from "@/lib/quill/higgsfield"
import type { QuillScene } from "@/lib/quill/types"
import {
  hasAffiliateDisclosure,
  hasAiLabel,
  normalizePostText,
} from "@/lib/relay/text"

/**
 * Finishing the owner's Higgsfield video (Higgsfield workflow, steps 5–8),
 * client-safe parts: the subtitle timeline, the on-screen label, the
 * platforms, and the post text for each platform.
 */

/** Burned into the top of every frame, for the whole video. */
export const ON_SCREEN_LABEL = `#ad · ${AI_LABEL_TEXT}`

export const FINISH_PLATFORMS = ["tiktok", "shopee_video"] as const
export type FinishPlatform = (typeof FINISH_PLATFORMS)[number]

export const FINISH_PLATFORM_NAME: Record<FinishPlatform, string> = {
  tiktok: "TikTok",
  shopee_video: "Shopee Video",
}

/**
 * Caption limits. TikTok's 2,200 characters is from its public help;
 * Shopee Video's caption limit wasn't verified, so it is kept short.
 */
export const FINISH_CAPTION_LIMIT: Record<
  FinishPlatform,
  { maxChars: number; verified: boolean }
> = {
  tiktok: { maxChars: 2200, verified: true },
  shopee_video: { maxChars: 150, verified: false },
}

/** What the owner does by hand when posting (no account access here). */
export const POSTING_STEPS: Record<FinishPlatform, string[]> = {
  tiktok: [
    "Upload video.mp4 in the TikTok app and paste post.txt as the caption.",
    'Turn on "AI-generated content" in More options before posting.',
    "Link the product with your TikTok Shop affiliate tools, or put your link where your account allows links.",
  ],
  shopee_video: [
    "Upload video.mp4 in the Shopee app (Me › Shopee Video › Upload) and paste post.txt as the caption.",
    "Tag the product with Add Products, so the sale is tracked to your Shopee affiliate account.",
    "Commission on Shopee Video is paid only for sellers with Commission XTRA: check the product still has it.",
  ],
}

export interface SubtitleCue {
  startMs: number
  endMs: number
  text: string
}

/**
 * One subtitle per scene, in order, stretched to the real video's length
 * (Higgsfield clips rarely match the planned seconds exactly).
 */
export function subtitleTimeline(
  scenes: readonly Pick<QuillScene, "caption" | "durationMs">[],
  videoMs: number,
): SubtitleCue[] {
  const planned = scenes.reduce((n, s) => n + Math.max(s.durationMs, 1), 0)
  if (planned <= 0 || videoMs <= 0) return []
  const cues: SubtitleCue[] = []
  let at = 0
  scenes.forEach((s, i) => {
    const end =
      i === scenes.length - 1
        ? videoMs
        : Math.round(at + (Math.max(s.durationMs, 1) / planned) * videoMs)
    cues.push({ startMs: at, endMs: end, text: s.caption.trim() })
    at = end
  })
  return cues.filter((c) => c.text && c.endMs > c.startMs)
}

/** Splits a caption into at most 3 lines of about `width` characters. */
export function wrapCaption(text: string, width = 24): string[] {
  const lines: string[] = []
  let line = ""
  for (const word of text.replace(/\s+/g, " ").trim().split(" ")) {
    if (line && (line + " " + word).length > width) {
      lines.push(line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(line)
  if (lines.length <= 3) return lines
  return [...lines.slice(0, 2), lines.slice(2).join(" ")]
}

/** The starting post text for a platform: Quill's caption, kept to its limit. */
export function finishPostText(
  platform: FinishPlatform,
  postCaption: string,
): string {
  if (platform === "tiktok") return normalizePostText(postCaption)
  // Shopee Video: the hook line, #ad and the AI label, plus a few tags.
  const lines = normalizePostText(postCaption).split("\n")
  const hook = lines[0] ?? ""
  const tags = (
    lines.find((l) => l.startsWith("#") && !/^#ad\b/i.test(l)) ?? ""
  )
    .split(/\s+/)
    .slice(0, 3)
    .join(" ")
  const short = [hook, `#ad · ${AI_LABEL_TEXT}.`, tags]
    .filter(Boolean)
    .join("\n")
  const limit = FINISH_CAPTION_LIMIT.shopee_video.maxChars
  return [...short].length <= limit
    ? short
    : `#ad · ${AI_LABEL_TEXT}.\n${hook}`.slice(0, limit).trim()
}

/** What is wrong with the post text for a platform (empty when fine). */
export function finishPostProblems(
  platform: FinishPlatform,
  raw: string,
  affiliateUrl: string,
): string[] {
  const text = normalizePostText(raw)
  const problems: string[] = []
  const name = FINISH_PLATFORM_NAME[platform]
  if (!text) problems.push(`The ${name} text is empty.`)
  const limit = FINISH_CAPTION_LIMIT[platform].maxChars
  if ([...text].length > limit)
    problems.push(`Keep the ${name} text to ${limit} characters.`)
  if (!hasAffiliateDisclosure(text))
    problems.push(`Add #ad to the ${name} text (${POST_DISCLOSURE}).`)
  if (!hasAiLabel(text))
    problems.push(`Add "${AI_LABEL_TEXT}" to the ${name} text.`)
  for (const url of text.match(/\bhttps?:\/\/[^\s<>"']+/gi) ?? [])
    if (url !== affiliateUrl)
      problems.push(
        `The ${name} text may only link to your affiliate link, not ${url.slice(0, 60)}.`,
      )
  return problems
}
