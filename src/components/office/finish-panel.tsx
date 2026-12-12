"use client"

import { useEffect, useState } from "react"
import {
  CircleAlert,
  CircleCheck,
  Download,
  LoaderCircle,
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
      {!finish ? (
        <p className="text-xs text-muted-foreground">
          Pixel adds a subtitle for each scene and &quot;#ad · Made with
          AI&quot; at the top, then Vera checks the result. This takes about as
          long as the video.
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
        </div>
      ) : null}
    </section>
  )
}
