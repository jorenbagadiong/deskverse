/**
 * Product details pasted from a shop listing (Higgsfield workflow).
 *
 * Some shop pages can't be read by Scout: Shopee and TikTok Shop only show
 * a product with JavaScript, behind bot checks, and Scout never runs
 * JavaScript or searches the web. So the owner can copy the listing's own
 * text (title, specifications, description) from the app or the browser
 * and paste it at Approve. Scout then reads that text as a seller-listing
 * source, exactly as if it had fetched the page as plain text.
 *
 * The text lives in the product's notes, after a fixed marker line, so it
 * is frozen in the run snapshot with the rest of the product (and needs no
 * new database column). Notes are never the owner's claims, so pasted text
 * is evidence for Scout, not something it has to prove.
 */

export const LISTING_MARKER =
  "--- Product details pasted from the shop listing ---"

/** Notes are capped at 5,000 characters; the pick's own lines need ~400. */
export const LISTING_TEXT_MAX = 4_000

/** The pseudo-address a pasted-listing source is recorded under. */
export const PASTED_LISTING_URL = "pasted:shop-listing"

export const PASTED_LISTING_LABEL = "Pasted from the shop listing"

/** The pasted listing text in a product's notes ("" when there is none). */
export function listingTextOf(notes: unknown): string {
  if (typeof notes !== "string") return ""
  const at = notes.indexOf(LISTING_MARKER)
  if (at === -1) return ""
  return notes.slice(at + LISTING_MARKER.length).trim()
}

/** The notes without the pasted listing section. */
export function notesWithoutListing(notes: string): string {
  const at = notes.indexOf(LISTING_MARKER)
  return (at === -1 ? notes : notes.slice(0, at)).trimEnd()
}

/**
 * Tidies pasted text so Scout finds facts in it: one "Label: value" per
 * line. Copying a listing gives tab-separated specification rows
 * ("Material<TAB>Stainless steel") and bulleted lines ("✅ Capacity:
 * 300ml"); both become "Label: value". Returns at most LISTING_TEXT_MAX
 * characters.
 */
export function normalizeListingText(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) =>
      line
        // Leading bullets, ticks and emoji ("•", "-", "✅", "👉"…).
        .replace(/^[\s\-–—*•·>»✓✔☑✅❌❎➤➢►▶︎️👉🔥⭐★☆💯🌟✨]+/u, "")
        .replace(/^\p{Extended_Pictographic}+\s*/u, "")
        // "Label<TAB>Value" (a copied specification table row).
        .replace(/^([^\t:：]{1,40}?)\t+(\S.*)$/, "$1: $2")
        .replace(/\t+/g, " ")
        .replace(/[  ]{2,}/g, " ")
        .trim(),
    )
  const out: string[] = []
  for (const line of lines) {
    if (line === "" && (out.length === 0 || out.at(-1) === "")) continue
    out.push(line)
  }
  const text = out.join("\n").trim()
  return text.length > LISTING_TEXT_MAX
    ? text.slice(0, LISTING_TEXT_MAX).trimEnd()
    : text
}

/** Notes with the listing section replaced (or removed when text is empty). */
export function withListingText(notes: string, text: string): string {
  const base = notesWithoutListing(notes)
  const listing = normalizeListingText(text)
  if (!listing) return base
  return `${base}${base ? "\n\n" : ""}${LISTING_MARKER}\n${listing}`
}
