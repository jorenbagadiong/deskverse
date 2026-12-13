/**
 * Where a Quill script's Higgsfield video stands, for the office's Quill
 * window list: the owner sees at a glance which scripts still need a video.
 */
export type ScriptVideoStatus = "none" | "uploaded" | "done" | "replaced"

export interface ScriptVideoBadge {
  label: string
  tone: "done" | "pending" | "muted"
  title: string
}

/** The small badge shown next to a script, or null for "needs a video". */
export function scriptVideoBadge(
  status: ScriptVideoStatus,
): ScriptVideoBadge | null {
  switch (status) {
    case "done":
      return {
        label: "Video done",
        tone: "done",
        title: "Pixel finished the video for this script.",
      }
    case "uploaded":
      return {
        label: "Video uploaded",
        tone: "pending",
        title: "The video is uploaded; Pixel hasn't finished it yet.",
      }
    case "replaced":
      return {
        label: "Old script",
        tone: "muted",
        title:
          "This script's product was removed from the ticket, so it can't take a video. Use the newer script.",
      }
    default:
      return null
  }
}
