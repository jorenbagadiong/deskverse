"use client"

import { useEffect, useRef, useState } from "react"
import { Dialog } from "radix-ui"
import { ExternalLink, LoaderCircle, Upload, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  NICHE_ANGLE_LABEL,
  PICK_SOURCE_LABEL,
  type Pick,
  type PickList,
} from "@/lib/scout/picks"
import { api } from "@/lib/tickets/client"

/**
 * Scout's top picks, in a modal over the office (Higgsfield workflow), so
 * the owner never leaves the office to check them. Reads GET
 * /api/scout/picks; "Load trend scan" sends a trend-scan JSON file to PUT.
 * All text is rendered as plain (escaped) text.
 */

export const PICKS_ENDPOINT = "/api/scout/picks"

interface PicksView {
  scan: { savedAt: string; products: number } | null
  list: PickList | null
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

function PickTable({ picks, label }: { picks: Pick[]; label: string }) {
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
    void api<PicksView>(PICKS_ENDPOINT).then((r) => {
      if (cancelled) return
      if (r.ok) {
        setView(r.data)
        setError(null)
      } else setError(r.error.message)
    })
    return () => {
      cancelled = true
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

  const list = view?.list ?? null
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs" />
        <Dialog.Content
          data-testid="picks-dialog"
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[min(60rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-2xl bg-card p-4 text-card-foreground shadow-raised ring-1 ring-border"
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
                  <PickTable picks={list.picks} label="Today's picks" />
                ) : null}
                {list.reserve.length ? (
                  <details className="text-xs">
                    <summary className="cursor-pointer font-medium">
                      Reserve ({list.reserve.length}): eligible, not picked
                      today
                    </summary>
                    <div className="mt-2">
                      <PickTable picks={list.reserve} label="Reserve" />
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
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
