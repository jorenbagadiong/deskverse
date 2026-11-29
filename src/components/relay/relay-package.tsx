"use client"

import { useEffect, useId, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import type {
  ChannelAccount,
  PostTextRecord,
  PublicationEvent,
  PublicationRecord,
} from "@/lib/relay/types"
import { ATTENTION_LABEL, PUBLICATION_STATUS_LABEL } from "@/lib/relay/types"
import { PLATFORM_LABEL } from "@/lib/tickets/types"
import { errorText, formatInZone, RequestIds } from "@/lib/tempo/ui"

import { api, ErrorNote, useQuery } from "../schedule/shared"
import { SimulateDialog, type Readiness } from "./relay-simulate-dialog"
import { DemoBadge, StatusBadge } from "./relay-workspace"

interface Detail {
  publication: PublicationRecord
  readiness: Readiness
  postText: PostTextRecord
  channel: ChannelAccount | null
  placement: { text: string; verified: boolean }
  integrity: { ok: boolean; problems: string[] }
  files: { name: string; bytes: number; sha256: string }[]
  history: PublicationEvent[]
}

export const EVENT_LABEL: Record<PublicationEvent["kind"], string> = {
  prepared: "Package prepared and verified",
  exported: "Exported (downloaded locally) — not published",
  simulated: "SIMULATED — NOT ACTUALLY PUBLISHED",
  needs_attention: "Needs Attention",
}

const ALL_FILES = ["video.mp4", "post.txt", "manifest.json", "manifest.sha256"]

/**
 * One DEMO package: preview, integrity, local downloads, export, the
 * deliberate simulation (demo channels only) and its history.
 */
export function RelayPackage({
  id,
  demo,
  simulatedLabel,
  mockLabel,
  refresh,
  onChanged,
  onClose,
}: {
  id: string
  demo: boolean
  simulatedLabel: string
  mockLabel: string
  refresh: number
  onChanged: (message: string) => void
  onClose: () => void
}) {
  const titleId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const detail = useQuery<Detail>(`/api/relay/publications/${id}`, refresh)
  const [error, setError] = useState("")
  const [failure, setFailure] = useState("")
  const [busy, setBusy] = useState(false)
  const ids = useRef(new RequestIds())
  const focused = useRef("")
  const loaded = detail.data?.publication.id
  useEffect(() => {
    if (loaded === id && focused.current !== id) {
      focused.current = id
      heading.current?.focus()
    }
  }, [id, loaded])

  if (detail.error) return <ErrorNote text={errorText(detail.error)} />
  if (!detail.data) return <p role="status">Loading package…</p>
  const {
    publication: p,
    readiness,
    postText,
    channel,
    placement,
    integrity,
    history,
  } = detail.data
  const fileUrl = (name: string, download = false) =>
    `/api/relay/publications/${p.id}/files/${name}${download ? "?download=1" : ""}`
  const open = p.status === "prepared" || p.status === "exported"
  const simulated = history.find((e) => e.kind === "simulated")

  async function act(
    op: "export" | "simulate",
    extra: { notes?: string; demoFailure?: boolean } = {},
  ) {
    setBusy(true)
    setError("")
    setFailure("")
    const path = `/api/relay/publications/${p.id}/${op}`
    const body =
      op === "export"
        ? { expectedRevision: p.revision }
        : {
            expectedRevision: p.revision,
            confirmed: true,
            ...(extra.notes ? { notes: extra.notes } : {}),
            ...(extra.demoFailure ? { demoFailure: true } : {}),
          }
    try {
      await api(path, {
        body: { ...body, requestId: ids.current.for({ path, body }) },
      })
      ids.current.settle()
      onChanged(
        op === "export"
          ? "DEMO package exported: download the files below. Not published."
          : `${simulatedLabel}. No social network was contacted.`,
      )
    } catch (err) {
      // A definite answer settles the request; an uncertain one keeps its
      // ID, so retrying can only replay it, never record a duplicate.
      const uncertain = (err as { uncertain?: boolean }).uncertain
      if (!uncertain) ids.current.settle()
      if ((err as { code?: string }).code === "simulation-failed") {
        setFailure(errorText(err))
        onChanged("The simulated posting step failed. Nothing was recorded.")
      } else {
        setError(errorText(err))
        onChanged(
          uncertain
            ? "The connection was interrupted."
            : "Relay refused the request.",
        )
      }
    } finally {
      setBusy(false)
    }
  }

  async function check() {
    setBusy(true)
    setError("")
    try {
      const result = await api<{ ok: boolean; reason: string | null }>(
        `/api/relay/publications/${p.id}/check`,
        { method: "POST" },
      )
      onChanged(
        result.ok
          ? "Integrity check passed."
          : "The package now needs attention.",
      )
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <article aria-labelledby={titleId} className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={titleId} ref={heading} tabIndex={-1} className="text-title">
          {p.display?.productName ?? "Package"}
        </h2>
        <Button variant="ghost" onClick={onClose}>
          Close package
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <DemoBadge />
        <StatusBadge status={p.status} />
      </div>
      {p.status === "simulated" && (
        <div
          role="status"
          className="space-y-1 rounded-md border border-violet-500/50 bg-violet-500/10 p-3 text-sm"
        >
          <p className="font-semibold tracking-wide">{simulatedLabel}</p>
          <p>
            {channel?.displayName ?? p.channelId} ({mockLabel}). Reference{" "}
            <span className="font-mono text-xs break-all">
              {p.simulationRef}
            </span>{" "}
            is a synthetic demo reference, not a post or a URL.
          </p>
          {simulated && (
            <p className="text-xs text-muted-foreground">
              Recorded{" "}
              {formatInZone(
                simulated.createdAt,
                readiness.schedule.ownerTimeZone,
              )}{" "}
              ({readiness.schedule.ownerTimeZone}) after your confirmation.
              {typeof simulated.details.notes === "string"
                ? ` Demo notes: “${simulated.details.notes}”`
                : ""}
            </p>
          )}
        </div>
      )}
      {p.status === "needs_attention" && p.attentionReason && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive"
        >
          Needs Attention: {ATTENTION_LABEL[p.attentionReason]} This package
          can&apos;t be exported or simulated any more, even if the cause is
          reverted.
        </p>
      )}

      {open && integrity.ok && (
        <video
          controls
          preload="metadata"
          className="aspect-[9/16] max-h-[28rem] w-auto rounded-md border bg-black"
          src={fileUrl("video.mp4")}
          aria-label="Package video preview"
        />
      )}

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Channel</dt>
        <dd>
          {channel
            ? `${channel.displayName} — mock, not connected`
            : p.channelId}
        </dd>
        <dt className="text-muted-foreground">Platform</dt>
        <dd>{PLATFORM_LABEL[p.platform]}</dd>
        <dt className="text-muted-foreground">Scheduled</dt>
        <dd>
          {formatInZone(p.scheduledAt, readiness.schedule.ownerTimeZone)} (
          {readiness.schedule.ownerTimeZone}, schedule revision{" "}
          {p.scheduleRevision})
        </dd>
        <dt className="text-muted-foreground">Affiliate link (frozen)</dt>
        <dd className="font-mono text-xs break-all">{p.affiliateUrl}</dd>
        <dt className="text-muted-foreground">Video</dt>
        <dd className="text-xs break-all">
          version {p.deliverableVersion} · SHA-256{" "}
          {p.deliverableSha256.slice(0, 16)}…
        </dd>
        <dt className="text-muted-foreground">Approval</dt>
        <dd className="text-xs">
          decision {p.decisionId.slice(0, 8)} · Vera review v{p.reviewVersion}
          {open
            ? readiness.approval.current && readiness.approval.eligible
              ? " · current and eligible"
              : " · no longer current or eligible"
            : ""}
        </dd>
        <dt className="text-muted-foreground">Integrity</dt>
        <dd className={integrity.ok ? "" : "text-destructive"}>
          {integrity.ok
            ? "All package files match the manifest."
            : integrity.problems.join(" ")}
        </dd>
      </dl>

      <section aria-label="Post text" className="space-y-1">
        <h3 className="text-sm font-medium">
          Post text (version {postText.version}, disclosure{" "}
          {postText.disclosure})
        </h3>
        <pre className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-2 text-sm whitespace-pre-wrap">
          {postText.body}
        </pre>
        <p className="text-xs text-muted-foreground">
          <strong>Link placement:</strong> {placement.text}
        </p>
      </section>

      {p.status !== "prepared" &&
        p.status !== "needs_attention" &&
        integrity.ok && (
          <section aria-label="Package files" className="space-y-1">
            <h3 className="text-sm font-medium">Download package files</h3>
            <ul className="flex flex-wrap gap-2">
              {ALL_FILES.map((name) => (
                <li key={name}>
                  <a
                    className="inline-flex rounded-md border px-2 py-1 text-xs underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                    href={fileUrl(name, true)}
                    download
                  >
                    {name}
                  </a>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Downloading is not publishing.
            </p>
          </section>
        )}

      {error && <ErrorNote text={error} />}
      {failure && (
        <div
          role="alert"
          className="space-y-1 rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-sm"
        >
          <p className="font-medium">Simulated posting failed</p>
          <p>{failure}</p>
          <p className="text-xs text-muted-foreground">
            Use “Review and simulate…” again to retry.
          </p>
        </div>
      )}
      {open && readiness.wouldFlag && p.status !== "needs_attention" && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
          {ATTENTION_LABEL[readiness.wouldFlag]} The next export, simulation or
          check will mark this package Needs Attention.
        </p>
      )}
      {demo && open && (
        <div className="flex flex-wrap gap-2">
          {p.status === "prepared" && (
            <Button
              onClick={() => act("export")}
              disabled={busy || !integrity.ok}
            >
              Export package
            </Button>
          )}
          {p.status === "exported" && (
            <SimulateDialog
              publication={p}
              postText={postText}
              channel={channel}
              readiness={readiness}
              integrityOk={integrity.ok}
              mockLabel={mockLabel}
              simulatedLabel={simulatedLabel}
              busy={busy}
              onSubmit={(input) => act("simulate", input)}
            />
          )}
          <Button variant="outline" onClick={check} disabled={busy}>
            Check integrity
          </Button>
        </div>
      )}

      <section aria-label="Package history" className="space-y-1">
        <h3 className="text-sm font-medium">History</h3>
        <ol className="space-y-1 text-xs">
          {history.map((e) => (
            <li key={e.id} className="rounded border px-2 py-1">
              r{e.revision} · {EVENT_LABEL[e.kind]}
              {e.reason ? ` — ${ATTENTION_LABEL[e.reason]}` : ""}
              {e.simulationRef ? ` — ${e.simulationRef}` : ""}
              {typeof e.details.notes === "string"
                ? ` — notes: “${e.details.notes}”`
                : ""}
              <span className="block text-muted-foreground">
                {new Date(e.createdAt)
                  .toISOString()
                  .replace("T", " ")
                  .slice(0, 19)}{" "}
                UTC
              </span>
            </li>
          ))}
        </ol>
        <p className="sr-only">
          Current status: {PUBLICATION_STATUS_LABEL[p.status]}
        </p>
      </section>
    </article>
  )
}
