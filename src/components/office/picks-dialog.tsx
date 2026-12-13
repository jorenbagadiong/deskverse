"use client"

import { useEffect, useRef, useState } from "react"
import { Dialog } from "radix-ui"
import {
  Check,
  Copy,
  ExternalLink,
  LoaderCircle,
  Upload,
  X,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { LISTING_TEXT_MAX } from "@/lib/scout/listing-text"
import {
  commissionText,
  NICHE_ANGLE_LABEL,
  PICK_SOURCE_LABEL,
  SHOP_GROUP_LABEL,
  SHOP_GROUPS,
  shopGroup,
  type Pick,
  type PickDecision,
  type PickList,
  type PickProgress,
  type ShopGroup,
} from "@/lib/scout/picks"
import { api } from "@/lib/tickets/client"

/**
 * Scout's top picks, in a modal over the office (Higgsfield workflow), so
 * the owner never leaves the office to check them. Reads GET
 * /api/scout/picks; "Load trend scan" sends a trend-scan JSON file to PUT.
 * All text is rendered as plain (escaped) text.
 *
 * Shopee and TikTok Shop only show a product with JavaScript, which Scout
 * never runs, so Approve also asks for the product details copied from the
 * shop page; Scout reads those instead. "Add product details" does the
 * same for a pick whose research already stopped, and Scout starts again.
 */

export const PICKS_ENDPOINT = "/api/scout/picks"

export const DECISIONS_ENDPOINT = "/api/scout/picks/decisions"

interface PicksView {
  scan: { savedAt: string; products: number } | null
  list: PickList | null
  decisions: Record<string, PickDecision>
  progress?: Record<string, PickProgress>
}

/** Stages where pasting (better) product details lets the work go on. */
const DETAILS_STAGES = new Set<PickProgress["stage"]>([
  "needs-reference",
  "research-stopped",
  "script-stopped",
])

const textareaClass =
  "min-h-32 rounded-lg bg-surface-sunken px-3 py-2 text-sm font-normal ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring"

function DetailsField({
  value,
  onChange,
  autoFocus = false,
  fromScan = false,
}: {
  value: string
  onChange: (value: string) => void
  autoFocus?: boolean
  /** The text came from the trend scan (the owner only checks it). */
  fromScan?: boolean
}) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      Product details from the shop page
      <textarea
        autoFocus={autoFocus}
        value={value}
        maxLength={LISTING_TEXT_MAX * 2}
        onChange={(e) => onChange(e.target.value)}
        placeholder={
          "Portable Electric Garlic Chopper 300ml\nCapacity: 300ml\nMaterial: food-grade plastic\nCharging: USB…"
        }
        className={textareaClass}
      />
      <span className="text-xs font-normal text-muted-foreground">
        {fromScan
          ? "Filled in from the trend scan, which read the shop's product page. Check it and fix anything wrong. "
          : "Open the product in the Shopee or TikTok Shop app or website, then copy the title, the Specifications and the Description, and paste them here. Scout can't open those shop pages itself. "}
        Lines like “Capacity: 300ml” become facts Quill can use (it needs at
        least 2).
      </span>
    </label>
  )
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
  onDetails: (pick: Pick) => void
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
        {a.progress[key] && DETAILS_STAGES.has(a.progress[key].stage) ? (
          <Button
            size="xs"
            variant="outline"
            className="mt-1 self-start"
            disabled={busy}
            onClick={() => a.onDetails(pick)}
            aria-label={`Add product details for ${pick.candidate.name}`}
          >
            Add product details
          </Button>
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

/** The shops a pick is sold on; "Both" stands out, it can earn twice. */
function ShopCell({ pick }: { pick: Pick }) {
  const c = pick.candidate
  const both = shopGroup(c) === "both"
  return (
    <div className="flex flex-col items-start gap-0.5">
      {both ? (
        <span
          data-shop-badge="both"
          className="rounded-full bg-status-completed/15 px-1.5 py-0.5 font-medium text-status-completed ring-1 ring-status-completed/40"
        >
          Both shops
        </span>
      ) : null}
      <span>{PICK_SOURCE_LABEL[c.source]}</span>
      {c.alsoOn.map((o) => {
        const href = safeHref(o.url)
        return href ? (
          <a
            key={o.source}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 underline"
          >
            {PICK_SOURCE_LABEL[o.source]}
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        ) : (
          <span key={o.source}>{PICK_SOURCE_LABEL[o.source]}</span>
        )
      })}
    </div>
  )
}

/** The Top picks shop filter: everything, or one group. */
function ShopFilter({
  value,
  onChange,
  picks,
}: {
  value: ShopGroup | "all"
  onChange: (v: ShopGroup | "all") => void
  picks: Pick[]
}) {
  const count = (g: ShopGroup) =>
    picks.filter((p) => shopGroup(p.candidate) === g).length
  const options: { id: ShopGroup | "all"; label: string; n: number }[] = [
    { id: "all", label: "All", n: picks.length },
    ...SHOP_GROUPS.map((g) => ({
      id: g,
      label: SHOP_GROUP_LABEL[g],
      n: count(g),
    })),
  ]
  return (
    <div role="radiogroup" aria-label="Shop" className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={
            value === o.id
              ? "rounded-full bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
              : "rounded-full px-2.5 py-1 text-xs text-muted-foreground ring-1 ring-border hover:bg-muted"
          }
        >
          {o.label} ({o.n})
        </button>
      ))}
    </div>
  )
}

/**
 * "View product", the Shopee Affiliate offer page (to check the offer and ask
 * for a sample) and the owner's own affiliate link, with a copy button.
 */
function PickLinks({ pick }: { pick: Pick }) {
  const c = pick.candidate
  const view = safeHref(c.url)
  const affiliate = safeHref(c.affiliateUrl)
  const offer = safeHref(c.offerUrl)
  const [copied, setCopied] = useState(false)
  if (!view && !affiliate && !offer) return null
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-normal">
      {view ? (
        <a
          href={view}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 text-muted-foreground underline"
        >
          View product
          <ExternalLink aria-hidden="true" className="size-3" />
        </a>
      ) : null}
      {offer ? (
        <a
          href={offer}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 text-muted-foreground underline"
          title="Shopee Affiliate offer details (check commission, ask for a sample)"
        >
          Offer details
          <ExternalLink aria-hidden="true" className="size-3" />
        </a>
      ) : null}
      {affiliate ? (
        <span className="inline-flex items-center gap-1">
          <a
            href={affiliate}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 text-muted-foreground underline"
          >
            Affiliate link
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
          <button
            type="button"
            className="rounded p-0.5 text-muted-foreground hover:bg-muted"
            aria-label={`Copy affiliate link for ${c.name}`}
            title={copied ? "Copied" : "Copy affiliate link"}
            onClick={() => {
              void navigator.clipboard?.writeText(affiliate).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              })
            }}
          >
            {copied ? (
              <Check aria-hidden="true" className="size-3" />
            ) : (
              <Copy aria-hidden="true" className="size-3" />
            )}
          </button>
        </span>
      ) : null}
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
            <th className="px-2 py-1.5 font-medium">Commission</th>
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
                  <PickLinks pick={p} />
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap tabular-nums">
                  PHP {c.pricePhp.toLocaleString("en-US")}
                </td>
                <td
                  className="px-2 py-1.5 whitespace-nowrap tabular-nums"
                  data-pick-commission
                >
                  {commissionText(p.candidate)}
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap">
                  <ShopCell pick={p} />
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
  const [shop, setShop] = useState<ShopGroup | "all">("all")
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
  const [details, setDetails] = useState("")
  const [detailsFor, setDetailsFor] = useState<Pick | null>(null)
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
      setLink(pick.candidate.affiliateUrl ?? "")
      setDetails(pick.candidate.details ?? "")
      setFormError(null)
    },
    onSkip: (key) => void decide({ action: "skip", key }, setError),
    onUndo: (key) => void decide({ action: "undo", key }, setError),
    onDetails: (pick) => {
      setDetailsFor(pick)
      setDetails(pick.candidate.details ?? "")
      setFormError(null)
    },
  }

  async function confirmDetails() {
    if (!detailsFor) return
    if (!details.trim()) {
      setFormError("Paste the product details from the shop page first.")
      return
    }
    const ok = await decide(
      {
        action: "details",
        key: detailsFor.candidate.key,
        listingText: details,
      },
      setFormError,
    )
    if (ok) setDetailsFor(null)
  }

  async function confirmApprove() {
    if (!approving) return
    const url = link.trim()
    if (!/^https:\/\/\S+$/.test(url)) {
      setFormError("Paste the full affiliate link, starting with https://")
      return
    }
    if (!details.trim()) {
      setFormError(
        "Paste the product details from the shop page: Scout can't open Shopee or TikTok Shop pages itself.",
      )
      return
    }
    const ok = await decide(
      {
        action: "approve",
        key: approving.candidate.key,
        affiliateUrl: url,
        listingText: details,
      },
      setFormError,
    )
    if (ok) setApproving(null)
  }

  const approvedCount = Object.values(actions.decisions).filter(
    (d) => d.status === "approved",
  ).length
  const list = view?.list ?? null
  const inShop = (p: Pick) => shop === "all" || shopGroup(p.candidate) === shop
  const shownPicks = list?.picks.filter(inShop) ?? []
  const shownReserve = list?.reserve.filter(inShop) ?? []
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
                {list.picks.length || list.reserve.length ? (
                  <ShopFilter
                    value={shop}
                    onChange={setShop}
                    picks={[...list.picks, ...list.reserve]}
                  />
                ) : null}
                {shownPicks.length ? (
                  <PickTable
                    picks={shownPicks}
                    label="Today's picks"
                    actions={actions}
                  />
                ) : list.picks.length ? (
                  <p className="text-xs text-muted-foreground">
                    None of today&apos;s picks are in this group. Look in the
                    reserve below, or choose another group.
                  </p>
                ) : null}
                {shownReserve.length ? (
                  <details className="text-xs">
                    <summary className="cursor-pointer font-medium">
                      Reserve ({shownReserve.length}): eligible, not picked
                      today
                    </summary>
                    <div className="mt-2">
                      <PickTable
                        picks={shownReserve}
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
                <DetailsField
                  value={details}
                  onChange={setDetails}
                  fromScan={Boolean(approving.candidate.details)}
                />
                <p className="rounded-lg bg-surface-sunken p-2 text-xs text-muted-foreground">
                  Deskverse creates the affiliate ticket for you (name, price,
                  shop, product link, your affiliate link and the product
                  details).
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
          {detailsFor ? (
            <div
              className="absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-black/50 p-4"
              data-testid="pick-details"
            >
              <form
                className="flex w-full max-w-md flex-col gap-3 rounded-xl bg-card p-4 ring-1 ring-border"
                onSubmit={(e) => {
                  e.preventDefault()
                  void confirmDetails()
                }}
              >
                <div>
                  <h3 className="font-semibold">
                    Product details for “{detailsFor.candidate.name}”
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Scout reads these instead of the shop page, then starts its
                    research again. Pasting again replaces the old details.
                  </p>
                </div>
                <DetailsField
                  value={details}
                  onChange={setDetails}
                  autoFocus
                  fromScan={Boolean(detailsFor.candidate.details)}
                />
                {formError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {formError}
                  </p>
                ) : null}
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setDetailsFor(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={busyKey === detailsFor.candidate.key}
                  >
                    Save and research again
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
