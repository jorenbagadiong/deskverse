"use client"

import { useEffect, useRef, useState } from "react"
import { Dialog } from "radix-ui"
import {
  CircleCheck,
  Link2,
  LoaderCircle,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react"

import { FinishPanel } from "@/components/office/finish-panel"
import { HiggsfieldPanel } from "@/components/tickets/higgsfield-panel"
import { Button } from "@/components/ui/button"
import type { QuillScript } from "@/lib/quill/types"
import {
  scriptVideoBadge,
  type ScriptVideoStatus,
} from "@/lib/quill/video-status"
import { api, uploadFile } from "@/lib/tickets/client"
import { assetEndpoint, productEndpoint } from "@/lib/tickets/types"
import { cn } from "@/lib/utils"

/**
 * Quill's latest script, in a modal over the office (Higgsfield workflow):
 * the hook, each scene's caption and voiceover, and the Higgsfield shot
 * list with Copy buttons, without opening a ticket. Reads GET
 * /api/quill/latest. All text is rendered as plain (escaped) text.
 */

export const LATEST_SCRIPTS_ENDPOINT = "/api/quill/latest"

interface Item {
  id: string
  ticketId: string
  ticketNumber: string
  ticketTitle: string
  productName: string
  scriptVersion: number
  createdAt: string
  videoStatus?: ScriptVideoStatus
}

interface OwnerVideo {
  assetId: string
  width: number
  height: number
  durationMs: number
  originalName: string
  uploadedAt: string
  problems: string[]
}

interface LatestView {
  scripts: Item[]
  script: (QuillScript & { ticketId: string }) | null
  video: OwnerVideo | null
}

/**
 * Step 4 of the daily flow: the owner uploads the MP4 made in Higgsfield.
 * It is stored on the pick's ticket like any product video (checked with
 * FFprobe there), then checked here for 9:16 and length.
 */
function VideoUpload({
  ticketId,
  productId,
  video,
  onUploaded,
}: {
  ticketId: string
  productId: string
  video: OwnerVideo | null
  onUploaded: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [link, setLink] = useState("")
  const [importing, setImporting] = useState(false)

  /** Adds the video from its Higgsfield link: no download/upload by hand. */
  async function importLink() {
    setError(null)
    setImporting(true)
    const r = await api(
      `${productEndpoint(ticketId, productId)}/assets/import`,
      { method: "POST", body: { url: link } },
    )
    setImporting(false)
    if (r.ok) {
      setLink("")
      onUploaded()
    } else setError(r.error.message)
  }
  const busy = progress !== null || importing

  async function send(file: File) {
    setError(null)
    if (file.type !== "video/mp4") {
      setError("Choose the MP4 file you downloaded from Higgsfield.")
      return
    }
    setProgress(0)
    const r = await uploadFile(
      `${productEndpoint(ticketId, productId)}/assets`,
      file,
      setProgress,
    )
    setProgress(null)
    if (input.current) input.current.value = ""
    if (r.ok) onUploaded()
    else setError(r.error.message)
  }

  return (
    <section
      aria-label="Your Higgsfield video"
      data-testid="owner-video"
      className="flex flex-col gap-2 rounded-lg p-2.5 text-sm ring-1 ring-border"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Your Higgsfield video</h3>
        <input
          ref={input}
          type="file"
          accept="video/mp4"
          className="sr-only"
          aria-label="Choose your Higgsfield MP4"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void send(file)
          }}
        />
        <Button
          size="xs"
          variant={video ? "outline" : "default"}
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {progress !== null ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Upload aria-hidden="true" />
          )}
          {progress !== null
            ? `Uploading ${Math.round(progress * 100)}%`
            : video
              ? "Replace video"
              : "Upload MP4"}
        </Button>
      </div>
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy) void importLink()
        }}
      >
        <input
          type="url"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          placeholder="…or paste the Higgsfield video link"
          aria-label="Higgsfield video link"
          className="min-w-0 flex-1 rounded-md bg-surface-sunken px-2 py-1 text-xs ring-1 ring-border"
        />
        <Button
          type="submit"
          size="xs"
          variant="outline"
          disabled={busy || link.trim() === ""}
        >
          {importing ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Link2 aria-hidden="true" />
          )}
          {importing ? "Adding…" : "Add from link"}
        </Button>
      </form>
      {error ? (
        <p role="alert" className="text-xs text-status-failed">
          {error}
        </p>
      ) : null}
      {video ? (
        <>
          <video
            controls
            preload="metadata"
            src={assetEndpoint(ticketId, productId, video.assetId)}
            className="mx-auto max-h-64 rounded-md bg-black"
          />
          <p className="text-xs text-muted-foreground">
            {video.originalName || "Video"} · {video.width}×{video.height} ·{" "}
            {(video.durationMs / 1000).toFixed(1)} s · uploaded{" "}
            {when(video.uploadedAt)}
          </p>
          {video.problems.length === 0 ? (
            <p className="flex items-center gap-1 text-xs text-status-completed">
              <CircleCheck className="size-3.5" aria-hidden="true" />
              Vertical 9:16 and the right length. Pixel adds the subtitles and
              labels now.
            </p>
          ) : (
            <ul className="flex flex-col gap-1 text-xs text-status-waiting">
              {video.problems.map((p) => (
                <li key={p} className="flex gap-1">
                  <TriangleAlert
                    className="mt-0.5 size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  {p}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          Make the clips from the shot list, join them into one vertical MP4
          without text, and upload it or paste its Higgsfield link here. Pixel
          adds the subtitles, #ad and the AI label by itself.
        </p>
      )}
    </section>
  )
}

const KIND_LABEL = {
  hook: "Hook",
  benefit: "Benefit",
  "call-to-action": "Call to action",
} as const

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })

function ScriptBody({ script }: { script: QuillScript }) {
  const d = script.document
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="office-script">
      <p className="text-xs text-muted-foreground">
        Version {script.scriptVersion} · about{" "}
        {(d.totalDurationMs / 1000).toFixed(0)} s · {d.scenes.length} scenes
        {script.integrity === "verified" ? "" : " · checksum mismatch"}
      </p>
      <ol aria-label="Scenes" className="flex flex-col gap-2">
        {d.scenes.map((s) => (
          <li
            key={s.id}
            className="flex flex-col gap-0.5 rounded-lg p-2.5 ring-1 ring-border"
          >
            <p className="text-xs font-semibold text-muted-foreground">
              {KIND_LABEL[s.kind]} ·{(s.durationMs / 1000).toFixed(1)} s
            </p>
            <p className="font-semibold break-words">{s.caption}</p>
            <p className="text-sm break-words">
              <span className="text-muted-foreground">Voiceover: </span>“
              {s.narration}”
            </p>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">
        On screen the whole time: {d.disclosure.text}
      </p>
    </div>
  )
}

export function ScriptDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [view, setView] = useState<LatestView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const url = selected
      ? `${LATEST_SCRIPTS_ENDPOINT}?scriptId=${encodeURIComponent(selected)}`
      : LATEST_SCRIPTS_ENDPOINT
    void api<LatestView>(url)
      .then((r) => {
        if (cancelled) return
        if (r.ok) {
          setView(r.data)
          setError(null)
        } else setError(r.error.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, selected, reload])

  const current = view?.script ?? null
  const item = view?.scripts.find((s) => s.id === current?.id)
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs" />
        <Dialog.Content
          data-testid="script-dialog"
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[min(72rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-2xl bg-card p-4 text-card-foreground shadow-raised ring-1 ring-border"
        >
          <header className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-lg font-semibold">
                Quill · Latest script
                {current ? ` · ${current.document.productName}` : ""}
              </Dialog.Title>
              <Dialog.Description className="text-sm text-muted-foreground">
                {item
                  ? `${item.ticketNumber} · written ${when(item.createdAt)}. Copy the shot list into Higgsfield, then upload the video.`
                  : "Approve a top pick: when Scout finishes, Quill writes the script and the Higgsfield shot list here."}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button size="icon-sm" variant="ghost" aria-label="Close">
                <X aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </header>

          {error ? (
            <p role="alert" className="text-sm text-status-failed">
              {error}
            </p>
          ) : null}
          {!view && !error ? (
            <p
              role="status"
              className="flex items-center gap-2 text-sm text-muted-foreground"
            >
              <LoaderCircle
                className="size-4 animate-spin"
                aria-hidden="true"
              />
              Loading Quill&apos;s scripts…
            </p>
          ) : null}
          {view && view.scripts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Quill hasn&apos;t written a script yet.
            </p>
          ) : null}

          {view && view.scripts.length > 0 ? (
            <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto md:grid-cols-[13rem_1fr_1fr]">
              <nav aria-label="Recent scripts" className="flex flex-col gap-1">
                <p className="text-xs font-semibold text-muted-foreground">
                  Recent scripts
                </p>
                {view.scripts.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-current={s.id === current?.id ? "true" : undefined}
                    disabled={loading}
                    onClick={() => {
                      setLoading(true)
                      setSelected(s.id)
                    }}
                    className={cn(
                      "flex flex-col rounded-md px-2 py-1.5 text-left text-xs ring-1 ring-transparent hover:bg-muted",
                      s.id === current?.id && "bg-muted ring-border",
                    )}
                  >
                    <span className="line-clamp-2 font-medium">
                      {s.productName}
                    </span>
                    <span className="text-muted-foreground">
                      {s.ticketNumber} · v{s.scriptVersion} ·{" "}
                      {when(s.createdAt)}
                    </span>
                    <VideoBadge status={s.videoStatus ?? "none"} />
                  </button>
                ))}
              </nav>
              {current ? (
                <div className="flex min-w-0 flex-col gap-3">
                  <VideoUpload
                    key={current.id}
                    ticketId={current.ticketId}
                    productId={current.document.productId}
                    video={view.video}
                    onUploaded={() => setReload((n) => n + 1)}
                  />
                  {view.video && view.video.problems.length === 0 ? (
                    <FinishPanel
                      scriptId={current.id}
                      videoAssetId={view.video.assetId}
                    />
                  ) : null}
                  <ScriptBody script={current} />
                </div>
              ) : null}
              {current?.document.higgsfield ? (
                <HiggsfieldPanel plan={current.document.higgsfield} />
              ) : current ? (
                <p className="text-xs text-muted-foreground">
                  This script was written before Quill made Higgsfield shot
                  lists. Run Quill again for one.
                </p>
              ) : null}
            </div>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** "Video done", "Video uploaded" or "Old script" under a script's name. */
function VideoBadge({ status }: { status: ScriptVideoStatus }) {
  const badge = scriptVideoBadge(status)
  if (!badge) return null
  return (
    <span
      title={badge.title}
      className={cn(
        "mt-1 self-start rounded-full px-1.5 py-0.5 text-[0.65rem] font-semibold",
        badge.tone === "done" &&
          "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
        badge.tone === "pending" &&
          "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
        badge.tone === "muted" && "bg-muted text-muted-foreground line-through",
      )}
    >
      {badge.tone === "done" ? "✓ " : ""}
      {badge.label}
    </span>
  )
}
