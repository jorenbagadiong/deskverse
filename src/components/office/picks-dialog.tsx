"use client"

import { useEffect, useRef, useState } from "react"
import { Dialog } from "radix-ui"
import { Check, ExternalLink, LoaderCircle, Upload, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  NICHE_ANGLE_LABEL,
  PICK_SOURCE_LABEL,
  type Pick,
  type PickDecision,
  type PickList,
  type PickProgress,
} from "@/lib/scout/picks"
import { api } from "@/lib/tickets/client"

/**
 * Scout's top picks, in a modal over the office (Higgsfield workflow), so
 * the owner never leaves the office to check them. Reads GET
 * /api/scout/picks; "Load trend scan" sends a trend-scan JSON file to PUT.
 * All text is rendered as plain (escaped) text.
 */

export const PICKS_ENDPOINT = "/api/scout/picks"

export const DECISIONS_ENDPOINT = "/api/scout/picks/decisions"

interface PicksView {
  scan: { savedAt: string; products: number } | null
  list: PickList | null
  decisions: Record<string, PickDecision>
  progress?: Record<string, PickProgress>
}

/** What the owner reads for each stage, and whether it is still moving. */
export function progressText(p: PickProgress | undefined): {
  text: string
  detail: string | null
  moving: boolean
  tone: "ok" | "wait" | "stop"
} {
  if (!p) return { text: "Starting…", detail: null, moving: true, tone: "wait" }
  switch (p.stage) {
    case "researching":
      return {
        text: "Scout is researching…",
        detail: null,
        moving: true,
        tone: "wait",
      }
    case "writing":
      return {
        text: "Quill is writing the script…",
        detail: null,
        moving: true,
        tone: "wait",
      }
    case "script-ready":
      return {
        text: "Script ready · waiting for your video",
        detail:
          "Open Quill's Latest script, make the video in Higgsfield, then upload it there.",
        moving: false,
        tone: "ok",
      }
    case "finished":
      return p.passed
        ? {
            text: "Finished · Vera passed · waiting for your approval",
            detail:
              "Open Quill's Latest script to check the posts and approve.",
            moving: false,
            tone: "ok",
          }
        : {
            text: "Finished · Vera found a problem",
            detail: "Open Quill's Latest script to see what to fix.",
            moving: false,
            tone: "stop",
          }
    case "approved":
      return {
        text: "Approved · ready to post",
        detail:
          "Download the TikTok and Shopee Video packages in Quill's Latest script.",
        moving: false,
        tone: "ok",
      }
    case "video-ready":
      return p.problems.length === 0
        ? {
            text: "Video uploaded",
            detail: null,
            moving: false,
            tone: "ok",
          }
        : {
            text: "Video uploaded · needs a fix",
            detail: p.problems.join(" "),
            moving: false,
            tone: "stop",
          }
    case "research-off":
      return {
        text: "Waiting: Scout's research is off",
        detail: p.message,
        moving: false,
        tone: "stop",
      }
    case "needs-reference":
      return {
        text: "Waiting: no product page to research",
        detail: p.message,
        moving: false,
        tone: "stop",
      }
    case "research-stopped":
      return {
        text: "Scout stopped",
        detail: p.message,
        moving: false,
        tone: "stop",
      }
    case "script-stopped":
      return {
        text: "Quill stopped",
        detail: p.message,
        moving: false,
        tone: "stop",
      }
    default:
      return {
        text: "Not started",
        detail: p.message,
        moving: false,
        tone: "stop",
      }
  }
}

interface RowActions {
  decisions: Record<string, PickDecision>
  progress: Record<string, PickProgress>
  busyKey: string | null
  onApprove: (pick: Pick) => void
  onSkip: (key: string) => void
  onUndo: (key: string) => void
}

function StatusCell({ pick, a }: { pick: Pick; a: RowActions }) {
  const key = pick.candidate.key
  const d = a.decisions[key]
  const busy = a.busyKey === key
  if (d?.status === "approved") {
    const p = progressText(a.progress[key])
    return (
      <div
        className="flex flex-col"
        data-pick-status="approved"
        data-pick-stage={a.progress[key]?.stage ?? "starting"}
      >
        <span className="font-semibold text-status-completed">
          Approved · {d.ticketNumber}
        </span>
        <span
          className={
            p.tone === "stop"
              ? "flex items-center gap-1 text-status-waiting"
              : p.tone === "ok"
                ? "flex items-center gap-1 font-medium text-foreground"
                : "flex items-center gap-1 text-muted-foreground"
          }
          title={p.detail ?? undefined}
        >
          {p.moving ? (
            <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
          ) : null}
          {p.text}
        </span>
        {p.detail ? (
          <span className="line-clamp-2 block max-w-64 whitespace-normal text-muted-foreground">
            {p.detail}
          </span>
        ) : null}
      </div>
    )
  }
  if (d?.status === "skipped")
    return (
      <div className="flex items-center gap-2" data-pick-status="skipped">
        <span className="text-muted-foreground">Skipped</span>
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => a.onUndo(key)}
        >
          Undo
        </Button>
      </div>
    )
  return (
    <div className="flex gap-1.5">
      <Button
        size="xs"
        disabled={busy}
        onClick={() => a.onApprove(pick)}
        aria-label={`Approve ${pick.candidate.name}`}
      >
        <Check aria-hidden="true" />
        Approve
      </Button>
      <Button
        size="xs"
        variant="outline"
        disabled={busy}
        onClick={() => a.onSkip(key)}
        aria-label={`Skip ${pick.candidate.name}`}
      >
        Skip
      </Button>
    </div>
  )
}

function safeHref(url: string | null) {
  if (!url) return null
  try {
    const u = new URL(url)
    return u.protocol === "https:" ? u.href : null
  } catch {
    return null
  }
}

function PickTable({
  picks,
  label,
  actions,
}: {
  picks: Pick[]
  label: string
  actions: RowActions
}) {
  return (
    <div className="overflow-x-auto rounded-lg ring-1 ring-border">
      <table aria-label={label} className="w-full text-left text-xs">
        <thead className="bg-surface-sunken text-muted-foreground">
          <tr>
            <th className="px-2 py-1.5 font-medium">#</th>
            <th className="px-2 py-1.5 font-medium">Product</th>
            <th className="px-2 py-1.5 font-medium">Price</th>
            <th className="px-2 py-1.5 font-medium">Shop</th>
            <th className="px-2 py-1.5 font-medium">Angle</th>
            <th className="px-2 py-1.5 font-medium">Why</th>
            <th className="px-2 py-1.5 text-right font-medium">Score</th>
            <th className="px-2 py-1.5 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {picks.map((p) => {
            const c = p.candidate
            const href = safeHref(c.url)
            return (
              <tr
                key={c.key}
                data-pick-rank={p.rank}
                className="border-t border-border align-top"
              >
                <td className="px-2 py-1.5 tabular-nums">{p.rank}</td>
                <td className="px-2 py-1.5 font-medium">
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 underline"
                    >
                      {c.name}
                      <ExternalLink aria-hidden="true" className="size-3" />
                    </a>
                  ) : (
                    c.name
                  )}
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap tabular-nums">
                  PHP {c.pricePhp.toLocaleString("en-US")}
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap">
                  {PICK_SOURCE_LABEL[c.source]}
                </td>
                <td className="px-2 py-1.5">
                  {c.angle ? (
                    NICHE_ANGLE_LABEL[c.angle]
                  ) : (
                    <span className="text-status-warning ring-status-warning/40 rounded-full px-1.5 py-0.5 ring-1">
                      Outside trend
                    </span>
                  )}
                </td>
                <td className="px-2 py-1.5 text-muted-foreground">
                  {p.why.join(" · ")}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums">
                  {p.score}
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap">
                  <StatusCell pick={p} a={actions} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function PicksDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [view, setView] = useState<PicksView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const load = () =>
      api<PicksView>(PICKS_ENDPOINT).then((r) => {
        if (cancelled) return
        if (r.ok) {
          setView(r.data)
          setError(null)
        } else setError(r.error.message)
      })
    void load()
    // While Scout or Quill works on an approved pick, refresh every 5 s.
    const timer = setInterval(() => {
      if (!cancelled) void load()
    }, 5_000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [open])

  async function upload(file: File) {
    setBusy(true)
    setError(null)
    try {
      let body: unknown
      try {
        body = JSON.parse(await file.text())
      } catch {
        setError("That file isn't valid JSON.")
        return
      }
      const r = await api<PicksView>(PICKS_ENDPOINT, { method: "PUT", body })
      if (r.ok) setView(r.data)
      else setError(r.error.message)
    } finally {
      setBusy(false)
      if (fileInput.current) fileInput.current.value = ""
    }
  }

  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [approving, setApproving] = useState<Pick | null>(null)
  const [link, setLink] = useState("")
  const [formError, setFormError] = useState<string | null>(null)

  async function decide(
    body: Record<string, string>,
    onError: (message: string) => void,
  ) {
    setBusyKey(body.key)
    try {
      const r = await api<{
        decisions: Record<string, PickDecision>
        progress?: Record<string, PickProgress>
      }>(DECISIONS_ENDPOINT, { method: "POST", body })
      if (!r.ok) {
        onError(r.error.message)
        return false
      }
      setView((v) =>
        v
          ? {
              ...v,
              decisions: r.data.decisions,
              progress: r.data.progress ?? v.progress,
            }
          : v,
      )
      return true
    } finally {
      setBusyKey(null)
    }
  }

  const actions: RowActions = {
    decisions: view?.decisions ?? {},
    progress: view?.progress ?? {},
    busyKey,
    onApprove: (pick) => {
      setApproving(pick)
      setLink("")
      setFormError(null)
    },
    onSkip: (key) => void decide({ action: "skip", key }, setError),
    onUndo: (key) => void decide({ action: "undo", key }, setError),
  }

  async function confirmApprove() {
    if (!approving) return
    const url = link.trim()
    if (!/^https:\/\/\S+$/.test(url)) {
      setFormError("Paste the full affiliate link, starting with https://")
      return
    }
    const ok = await decide(
      { action: "approve", key: approving.candidate.key, affiliateUrl: url },
      setFormError,
    )
    if (ok) setApproving(null)
  }

  const approvedCount = Object.values(actions.decisions).filter(
    (d) => d.status === "approved",
  ).length
  const list = view?.list ?? null
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs" />
        <Dialog.Content
          data-testid="picks-dialog"
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[min(72rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-2xl bg-card p-4 text-card-foreground shadow-raised ring-1 ring-border"
        >
          <header className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-lg font-semibold">
                Scout · Top picks
                {list ? ` for ${list.weekday} ${list.date}` : ""}
              </Dialog.Title>
              <Dialog.Description className="text-xs text-muted-foreground">
                {list
                  ? `${list.picks.length} of ${list.count} picks (${list.nicheSlots} home & kitchen, ${list.trendSlots} outside trends) from ${view!.scan!.products} scanned products, saved ${new Date(view!.scan!.savedAt).toLocaleString()}.`
                  : "Ranked from your latest trend scan: 10 on weekdays, 20 on Saturdays."}
                {list ? ` ${approvedCount} approved.` : ""}
              </Dialog.Description>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              aria-label="Trend scan file"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void upload(f)
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              {busy ? (
                <LoaderCircle
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : (
                <Upload aria-hidden="true" />
              )}
              Load trend scan
            </Button>
            <Dialog.Close asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Close top picks"
              >
                <X aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </header>

          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            {error ? (
              <p
                role="alert"
                className="rounded-lg bg-destructive/10 p-2 text-sm text-destructive ring-1 ring-destructive/30"
              >
                {error}
              </p>
            ) : null}
            {!view && !error ? (
              <p
                role="status"
                className="flex items-center gap-2 text-sm text-muted-foreground"
              >
                <LoaderCircle
                  aria-hidden="true"
                  className="size-4 animate-spin motion-reduce:animate-none"
                />
                Loading the picks…
              </p>
            ) : null}
            {view && !list ? (
              <p className="text-sm text-muted-foreground">
                No trend scan yet. Click <strong>Load trend scan</strong> and
                choose the JSON file from your trend scan.
              </p>
            ) : null}
            {list ? (
              <>
                {list.warnings.map((w) => (
                  <p
                    key={w}
                    className="text-status-warning ring-status-warning/40 rounded-lg p-2 text-xs ring-1"
                  >
                    {w}
                  </p>
                ))}
                {list.picks.length ? (
                  <PickTable
                    picks={list.picks}
                    label="Today's picks"
                    actions={actions}
                  />
                ) : null}
                {list.reserve.length ? (
                  <details className="text-xs">
                    <summary className="cursor-pointer font-medium">
                      Reserve ({list.reserve.length}): eligible, not picked
                      today
                    </summary>
                    <div className="mt-2">
                      <PickTable
                        picks={list.reserve}
                        label="Reserve"
                        actions={actions}
                      />
                    </div>
                  </details>
                ) : null}
                {list.rejected.length ? (
                  <details className="text-xs">
                    <summary className="cursor-pointer font-medium">
                      Not eligible ({list.rejected.length})
                    </summary>
                    <ul className="mt-2 list-disc pl-5 text-muted-foreground">
                      {list.rejected.map((r, i) => (
                        <li key={`${r.candidate.key}-${i}`}>
                          <span className="text-foreground">
                            {r.candidate.name}
                          </span>
                          : {r.reasons.join(" ")}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </>
            ) : null}
          </div>
          {approving ? (
            <div
              className="absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-black/50 p-4"
              data-testid="approve-pick"
            >
              <form
                className="flex w-full max-w-md flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-border"
                onSubmit={(e) => {
                  e.preventDefault()
                  void confirmApprove()
                }}
              >
                <div>
                  <h3 className="font-semibold">
                    Approve “{approving.candidate.name}”
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    PHP {approving.candidate.pricePhp} ·{" "}
                    {PICK_SOURCE_LABEL[approving.candidate.source]} ·{" "}
                    {approving.candidate.angle
                      ? NICHE_ANGLE_LABEL[approving.candidate.angle]
                      : "Outside trend"}
                  </p>
                </div>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Your affiliate link
                  <input
                    autoFocus
                    type="url"
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                    placeholder="https://s.shopee.ph/…"
                    className="h-10 rounded-lg bg-surface-sunken px-3 text-sm font-normal ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <span className="text-xs font-normal text-muted-foreground">
                    Copy it from the Shopee or TikTok Shop affiliate page. Never
                    your password.
                  </span>
                </label>
                <p className="rounded-lg bg-surface-sunken p-2 text-xs text-muted-foreground">
                  Deskverse creates the affiliate ticket for you (name, price,
                  shop, product link and your affiliate link).
                </p>
                {formError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {formError}
                  </p>
                ) : null}
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setApproving(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={busyKey === approving.candidate.key}
                  >
                    Create ticket
                  </Button>
                </div>
              </form>
            </div>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
