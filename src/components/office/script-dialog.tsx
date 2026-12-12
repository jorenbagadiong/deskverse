"use client"

import { useEffect, useState } from "react"
import { Dialog } from "radix-ui"
import { LoaderCircle, X } from "lucide-react"

import { HiggsfieldPanel } from "@/components/tickets/higgsfield-panel"
import { Button } from "@/components/ui/button"
import type { QuillScript } from "@/lib/quill/types"
import { api } from "@/lib/tickets/client"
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
}

interface LatestView {
  scripts: Item[]
  script: (QuillScript & { ticketId: string }) | null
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
  }, [open, selected])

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
                  </button>
                ))}
              </nav>
              {current ? <ScriptBody script={current} /> : null}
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
