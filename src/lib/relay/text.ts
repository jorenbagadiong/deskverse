/**
 * Relay post text (DV-007B1): a deterministic template the owner reviews,
 * edits and saves. No AI, no invented claims: the template only uses the
 * product name, a fixed affiliate disclosure and a neutral pointer to the
 * platform's link location. Client-safe (pure functions).
 */

import type { RelayPlatform } from "@/lib/relay/types"

/** The disclosure the template always includes (FTC-style plain wording). */
export const TEMPLATE_DISCLOSURE =
  "#ad — I may earn a commission when you purchase through my link."

/**
 * Phrases accepted as a clear affiliate disclosure in the post text. The
 * video already carries its own on-screen disclosure (Pixel); this checks
 * the post text separately.
 */
const DISCLOSURES: { label: string; pattern: RegExp }[] = [
  { label: "#ad", pattern: /(^|[\s(])#ad(?![\p{L}\p{N}_])/iu },
  { label: "Ad:", pattern: /(^|\n)\s*ad\s*[:—–-]/i },
  { label: "advertisement", pattern: /\badvertisement\b/i },
  { label: "sponsored", pattern: /\bsponsored\b/i },
  { label: "paid partnership", pattern: /\bpaid partnership\b/i },
]

/** The AI label the template adds when the video was made with AI (Higgsfield). */
export const TEMPLATE_AI_LABEL = "Made with AI."

/**
 * Phrases accepted as a clear AI-generated label in the post text. TikTok
 * also asks creators to switch on its own "AI-generated content" setting
 * when posting; the text label is in addition to that, not instead of it.
 */
const AI_LABELS: RegExp[] = [
  /\bmade with ai\b/i,
  /\bai[- ]generated\b/i,
  /\bgenerated (with|by) ai\b/i,
  /\bcreated (with|by|using) ai\b/i,
  /(^|[\s(])#(ai|aigenerated|madewithai)(?![\p{L}\p{N}_])/iu,
]

export const hasAiLabel = (text: string) => AI_LABELS.some((p) => p.test(text))

/** Whether the text has a clear affiliate disclosure (#ad, Ad:, sponsored…). */
export const hasAffiliateDisclosure = (text: string) =>
  DISCLOSURES.some((d) => d.pattern.test(text))

export interface PostTextOptions {
  /** The video was made with AI (for example in Higgsfield). */
  aiGenerated?: boolean
}

/**
 * Text limits per platform, from the platforms' public documentation at
 * the time of writing. Relay never posts in DV-007B1; re-verify these
 * before any real integration.
 */
export const POST_TEXT_LIMITS: Record<
  RelayPlatform,
  { maxChars: number; titleMaxChars?: number; maxHashtags?: number }
> = {
  tiktok: { maxChars: 2200 },
  youtube_shorts: { maxChars: 5000, titleMaxChars: 100 },
  instagram_reels: { maxChars: 2200, maxHashtags: 30 },
}

export const PLATFORM_NAME: Record<RelayPlatform, string> = {
  tiktok: "TikTok",
  youtube_shorts: "YouTube Shorts",
  instagram_reels: "Instagram Reels",
}

/**
 * Where the owner should place the frozen affiliate link. Only the YouTube
 * statement is verified (YouTube Help: links in Shorts descriptions and
 * comments aren't clickable); the others say what wasn't verified.
 */
export const LINK_PLACEMENT: Record<
  RelayPlatform,
  { text: string; verified: boolean }
> = {
  tiktok: {
    text: "Put the link where your TikTok account allows links (for example your profile link). Whether links in TikTok captions are clickable for your account wasn't verified.",
    verified: false,
  },
  youtube_shorts: {
    text: "Links in YouTube Shorts descriptions and comments aren't clickable. Use a link location YouTube allows, such as your channel links or a brand-deal link your partner reported to YouTube.",
    verified: true,
  },
  instagram_reels: {
    text: "Put the link where your Instagram account allows links (for example your profile link). Whether links in Reels captions are clickable wasn't verified.",
    verified: false,
  },
}

/** The deterministic starting text. The owner must review and save it. */
export function postTemplate(
  productName: string,
  { aiGenerated = false }: PostTextOptions = {},
) {
  const name = productName.replace(/\s+/g, " ").trim()
  return [
    `Discover the ${name}.`,
    "",
    TEMPLATE_DISCLOSURE,
    ...(aiGenerated ? [TEMPLATE_AI_LABEL] : []),
    "",
    "See the product link in the location indicated for this platform.",
  ].join("\n")
}

export function normalizePostText(text: string) {
  return text.replace(/\r\n?/g, "\n").trim()
}

export type PostTextCheck =
  | { ok: true; text: string; disclosure: string }
  | { ok: false; problems: string[] }

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/gi

/**
 * Validates owner-edited post text for one platform. A URL may appear in
 * the text only if it is exactly the frozen affiliate destination, so the
 * text can never point somewhere the approval didn't cover.
 */
export function checkPostText(
  raw: unknown,
  platform: RelayPlatform,
  affiliateUrl: string,
  { aiGenerated = false }: PostTextOptions = {},
): PostTextCheck {
  if (typeof raw !== "string")
    return { ok: false, problems: ["Send the post text as a string."] }
  const text = normalizePostText(raw)
  const problems: string[] = []
  const limits = POST_TEXT_LIMITS[platform]
  if (!text) problems.push("The post text is empty.")
  if ([...text].length > limits.maxChars)
    problems.push(
      `${PLATFORM_NAME[platform]} allows at most ${limits.maxChars} characters.`,
    )
  // Tabs and newlines only; no other control characters.
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text))
    problems.push("Remove control characters from the post text.")
  const disclosure = DISCLOSURES.find((d) => d.pattern.test(text))
  if (!disclosure)
    problems.push(
      'Add a clear affiliate disclosure, such as "#ad — I may earn a commission when you purchase through my link."',
    )
  if (aiGenerated && !hasAiLabel(text))
    problems.push(
      `This video was made with AI: add a clear label such as "${TEMPLATE_AI_LABEL}" (and switch on the platform's AI-generated content setting when you post).`,
    )
  for (const url of text.match(URL_PATTERN) ?? [])
    if (url.replace(/[.,;:!?)]+$/, "") !== affiliateUrl)
      problems.push(
        "The only link allowed in the post text is the approved affiliate destination, exactly as frozen.",
      )
  if (limits.titleMaxChars !== undefined) {
    const title = text.split("\n")[0]
    if ([...title].length > limits.titleMaxChars)
      problems.push(
        `The first line becomes the ${PLATFORM_NAME[platform]} title: keep it to ${limits.titleMaxChars} characters.`,
      )
    if (/[<>]/.test(text))
      problems.push(
        `${PLATFORM_NAME[platform]} doesn't allow < or > in titles and descriptions.`,
      )
  }
  if (limits.maxHashtags !== undefined) {
    const tags = text.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []
    if (tags.length > limits.maxHashtags)
      problems.push(
        `${PLATFORM_NAME[platform]} allows at most ${limits.maxHashtags} hashtags.`,
      )
  }
  return problems.length
    ? { ok: false, problems: [...new Set(problems)] }
    : { ok: true, text, disclosure: disclosure!.label }
}
