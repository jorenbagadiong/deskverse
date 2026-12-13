"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import {
  CircleAlert,
  CircleCheck,
  Download,
  LoaderCircle,
  Share2,
  Smartphone,
  Sparkles,
  TriangleAlert,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  FINISH_CAPTION_LIMIT,
  FINISH_PLATFORM_NAME,
  FINISH_PLATFORMS,
  finishPostProblems,
  type FinishPlatform,
} from "@/lib/higgsfield/finish"
import { api } from "@/lib/tickets/client"

/**
 * Steps 5–8 of the Higgsfield workflow, under the owner's uploaded video:
 * Pixel's finish (subtitles, "#ad · Made with AI"), Vera's checks, the
 * post text for TikTok and Shopee Video, the final approval, and the
 * posting packages to download. All text is rendered as plain text.
 */

interface Check {
  id: string
  label: string
  status: "pass" | "warn" | "fail"
  detail: string
}

interface View {
  finish: {
    id: string
    createdAt: string
    source: { assetId: string }
    subtitles: unknown[]
    output: { durationMs: number; hasAudio: boolean }
  } | null
  review: { passed: boolean; checks: Check[] } | null
  approval: {
    approvedAt: string
    packages: {
      platform: FinishPlatform
      files: { name: string; bytes: number; sha256: string }[]
      steps: string[]
    }[]
  } | null
  posts: Record<FinishPlatform, string>
  affiliateUrl: string
}

const endpoint = (scriptId: string) =>
  `/api/higgsfield/${encodeURIComponent(scriptId)}`

const fileUrl = (
  scriptId: string,
  finishId: string,
  name: string,
  platform?: FinishPlatform,
  download = false,
) => {
  const q = new URLSearchParams()
  if (platform) q.set("platform", platform)
  if (download) q.set("download", "1")
  const qs = q.toString()
  return `${endpoint(scriptId)}/files/${finishId}/${name}${qs ? `?${qs}` : ""}`
}

const ICON = {
  pass: (
    <CircleCheck
      className="size-3.5 text-status-completed"
      aria-hidden="true"
    />
  ),
  warn: (
    <TriangleAlert
      className="size-3.5 text-status-waiting"
      aria-hidden="true"
    />
  ),
  fail: (
    <CircleAlert className="size-3.5 text-status-failed" aria-hidden="true" />
  ),
}

export function FinishPanel({
  scriptId,
  videoAssetId,
}: {
  scriptId: string
  /** Changes when the owner uploads another video. */
  videoAssetId: string
}) {
  const [view, setView] = useState<View | null>(null)
  const [busy, setBusy] = useState<"finish" | "approve" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [posts, setPosts] = useState<Record<FinishPlatform, string> | null>(
    null,
  )

  useEffect(() => {
    let cancelled = false
    void api<View>(endpoint(scriptId)).then((r) => {
      if (cancelled) return
      if (r.ok) {
        setView(r.data)
        setPosts(r.data.posts)
      } else setError(r.error.message)
    })
    return () => {
      cancelled = true
    }
  }, [scriptId, videoAssetId])

  // Pixel and Vera start by themselves once per uploaded video: when the
  // panel first sees a video with no finish made from it. "Finish again"
  // stays for a re-run; a failed run isn't retried until the video changes.
  const autoStarted = useRef<string | null>(null)
  const needsFinish =
    view !== null &&
    (view.finish === null || view.finish.source?.assetId !== videoAssetId)
  useEffect(() => {
    if (!needsFinish || busy !== null) return
    if (autoStarted.current === videoAssetId) return
    autoStarted.current = videoAssetId
    void run("finish")
    // run is stable enough here: it only reads state set before this point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsFinish, videoAssetId, busy])

  async function run(kind: "finish" | "approve") {
    setBusy(kind)
    setError(null)
    const r = await api<View>(`${endpoint(scriptId)}/${kind}`, {
      method: "POST",
      body:
        kind === "approve" ? { finishId: view?.finish?.id, posts } : undefined,
    })
    setBusy(null)
    if (r.ok) {
      setView(r.data)
      setPosts(r.data.posts)
    } else setError(r.error.message)
  }

  if (!view)
    return error ? (
      <p role="alert" className="text-xs text-status-failed">
        {error}
      </p>
    ) : null
  const finish = view.finish
  const fresh = finish && view.review
  return (
    <section
      aria-label="Finish and post"
      data-testid="finish-panel"
      className="flex flex-col gap-3 rounded-lg p-2.5 text-sm ring-1 ring-border"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Pixel · Vera · Relay</h3>
        <Button
          size="xs"
          variant={finish ? "outline" : "default"}
          disabled={busy !== null}
          onClick={() => void run("finish")}
        >
          {busy === "finish" ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles aria-hidden="true" />
          )}
          {busy === "finish"
            ? "Pixel is finishing…"
            : finish
              ? "Finish again"
              : "Finish with Pixel"}
        </Button>
      </div>
      {!finish || busy === "finish" ? (
        <p className="text-xs text-muted-foreground">
          Pixel adds a subtitle for each scene and &quot;#ad · Made with
          AI&quot; at the top, then Vera checks the result. It starts by itself
          when a video arrives and takes about as long as the video.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-status-failed">
          {error}
        </p>
      ) : null}

      {finish ? (
        <>
          <video
            controls
            preload="metadata"
            src={fileUrl(scriptId, finish.id, "video.mp4")}
            className="mx-auto max-h-72 rounded-md bg-black"
          />
          {view.review ? (
            <div className="flex flex-col gap-1" data-testid="vera-checks">
              <p className="text-xs font-semibold">
                Vera: {view.review.passed ? "passed" : "found a problem to fix"}
              </p>
              <ul className="flex flex-col gap-1 text-xs">
                {view.review.checks.map((c) => (
                  <li key={c.id} className="flex gap-1.5" data-check={c.status}>
                    <span className="mt-0.5">{ICON[c.status]}</span>
                    <span>
                      <span className="font-medium">{c.label}.</span>{" "}
                      <span className="text-muted-foreground">{c.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}

      {fresh && view.review?.passed && posts ? (
        <div className="flex flex-col gap-2" data-testid="post-texts">
          <p className="text-xs font-semibold">Post text</p>
          {FINISH_PLATFORMS.map((p) => {
            const problems = finishPostProblems(p, posts[p], view.affiliateUrl)
            return (
              <label key={p} className="flex flex-col gap-1 text-xs">
                <span className="flex justify-between">
                  <span className="font-medium">{FINISH_PLATFORM_NAME[p]}</span>
                  <span className="text-muted-foreground">
                    {[...posts[p]].length}/{FINISH_CAPTION_LIMIT[p].maxChars}
                    {FINISH_CAPTION_LIMIT[p].verified
                      ? ""
                      : " (limit not verified)"}
                  </span>
                </span>
                <textarea
                  value={posts[p]}
                  rows={p === "tiktok" ? 6 : 3}
                  onChange={(e) => setPosts({ ...posts, [p]: e.target.value })}
                  className="rounded-md bg-surface-sunken p-2 text-xs ring-1 ring-border"
                />
                {problems.map((m) => (
                  <span key={m} className="text-status-waiting">
                    {m}
                  </span>
                ))}
              </label>
            )
          })}
          <Button
            size="sm"
            disabled={
              busy !== null ||
              FINISH_PLATFORMS.some(
                (p) =>
                  finishPostProblems(p, posts[p], view.affiliateUrl).length > 0,
              )
            }
            onClick={() => void run("approve")}
          >
            {busy === "approve" ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <CircleCheck aria-hidden="true" />
            )}
            {view.approval
              ? "Approve again"
              : "Approve and make posting packages"}
          </Button>
        </div>
      ) : null}

      {finish && view.approval ? (
        <div className="flex flex-col gap-2" data-testid="packages">
          <p className="text-xs font-semibold text-status-completed">
            Approved. Post these by hand; nothing was posted for you.
          </p>
          {view.approval.packages.map((pkg) => (
            <div
              key={pkg.platform}
              className="flex flex-col gap-1 rounded-md bg-surface-sunken p-2 text-xs"
            >
              <p className="font-medium">
                {FINISH_PLATFORM_NAME[pkg.platform]}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {pkg.files.map((f) => (
                  <Button key={f.name} asChild size="xs" variant="outline">
                    <a
                      href={fileUrl(
                        scriptId,
                        finish.id,
                        f.name,
                        pkg.platform,
                        true,
                      )}
                      download
                    >
                      <Download aria-hidden="true" />
                      {f.name}
                    </a>
                  </Button>
                ))}
              </div>
              <ol className="list-decimal pl-4 text-muted-foreground">
                {pkg.steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
            </div>
          ))}
          <PhoneHandoff
            videoUrl={fileUrl(scriptId, finish.id, "video.mp4")}
            downloadUrl={fileUrl(
              scriptId,
              finish.id,
              "video.mp4",
              undefined,
              true,
            )}
            caption={posts?.shopee_video ?? view.posts.shopee_video}
          />
        </div>
      ) : null}
    </section>
  )
}

const noSubscribe = () => () => {}

/** Whether this browser can hand a video file to the system share window. */
function canShareFiles() {
  try {
    const probe = new File([], "video.mp4", { type: "video/mp4" })
    return (
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [probe] })
    )
  } catch {
    return false
  }
}

/**
 * Getting the finished video onto the phone, where TikTok and Shopee Video
 * are posted from. "Send to phone" opens the computer's share window
 * (Nearby Share, Phone Link, Messenger…) with the video, where the browser
 * can share files; "Download" saves it on this computer otherwise.
 */
function PhoneHandoff({
  videoUrl,
  downloadUrl,
  caption,
}: {
  videoUrl: string
  downloadUrl: string
  caption: string
}) {
  const [state, setState] = useState<"idle" | "busy" | "copied">("idle")
  const [note, setNote] = useState<string | null>(null)
  const canShare = useSyncExternalStore(noSubscribe, canShareFiles, () => false)

  async function share() {
    setNote(null)
    setState("busy")
    try {
      const blob = await (await fetch(videoUrl, { cache: "no-store" })).blob()
      const file = new File([blob], "video.mp4", { type: "video/mp4" })
      await navigator.share({ files: [file], text: caption })
      setState("idle")
    } catch (error) {
      setState("idle")
      if (error instanceof DOMException && error.name === "AbortError") return
      setNote("Sharing didn't work here. Use Download instead.")
    }
  }

  async function copyCaption() {
    try {
      await navigator.clipboard.writeText(caption)
      setState("copied")
      setTimeout(() => setState("idle"), 2000)
    } catch {
      setNote("Couldn't copy. Select the post text above and copy it.")
    }
  }

  return (
    <div
      data-testid="phone-handoff"
      className="flex flex-col gap-1.5 rounded-md bg-surface-sunken p-2 text-xs"
    >
      <p className="flex items-center gap-1 font-medium">
        <Smartphone className="size-3.5" aria-hidden="true" />
        Get it on your phone
      </p>
      <div className="flex flex-wrap gap-1.5">
        {canShare ? (
          <Button
            size="xs"
            disabled={state === "busy"}
            onClick={() => void share()}
          >
            {state === "busy" ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <Share2 aria-hidden="true" />
            )}
            Send to phone
          </Button>
        ) : null}
        <Button asChild size="xs" variant={canShare ? "outline" : "default"}>
          <a href={downloadUrl} download>
            <Download aria-hidden="true" />
            Download video
          </a>
        </Button>
        <Button size="xs" variant="outline" onClick={() => void copyCaption()}>
          {state === "copied" ? "Copied" : "Copy post text"}
        </Button>
      </div>
      <p className="text-muted-foreground">
        {canShare
          ? "Send to phone opens your computer's share window: pick Nearby Share, Phone Link or a chat app, then save the video on your phone."
          : "Download it, then send it to your phone (for example in a chat app to yourself) and save it to your Gallery."}
      </p>
      {note ? <p className="text-status-waiting">{note}</p> : null}
    </div>
  )
}
