"use client"

import { useId, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import type {
  ChannelAccount,
  PostTextRecord,
  RelayPlatform,
} from "@/lib/relay/types"
import {
  checkPostText,
  normalizePostText,
  POST_TEXT_LIMITS,
} from "@/lib/relay/text"
import { PLATFORM_LABEL } from "@/lib/tickets/types"
import type { ScheduleRecord } from "@/lib/tempo/types"
import { errorText, formatInZone, RequestIds } from "@/lib/tempo/ui"

import { api, Confirm, ErrorNote, useQuery } from "../schedule/shared"

interface Candidate {
  schedule: ScheduleRecord
  eligible: boolean
  blockers: string[]
  channel: ChannelAccount | null
  productName: string
  affiliateUrl: string
  placement: { text: string; verified: boolean } | null
  template: string
  latestPostText: PostTextRecord | null
}

/**
 * Preparation for one schedule: live eligibility, frozen affiliate link,
 * owner-reviewed post text (saved as an immutable version) and the
 * deliberate Prepare action.
 */
export function RelayPrepare({
  scheduleId,
  demo,
  onPrepared,
  onClose,
}: {
  scheduleId: string
  demo: boolean
  onPrepared: (message: string, publicationId?: string) => void
  onClose: () => void
}) {
  const id = useId()
  const query = useQuery<Candidate>(`/api/relay/candidates/${scheduleId}`, 0)
  const [draft, setDraft] = useState<string | null>(null)
  const [saved, setSaved] = useState<PostTextRecord | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const saveIds = useRef(new RequestIds())
  const prepareIds = useRef(new RequestIds())

  if (query.error) return <ErrorNote text={errorText(query.error)} />
  if (!query.data) return <p role="status">Loading…</p>
  const c = query.data
  const platform = c.schedule.platform as RelayPlatform
  const current = saved ?? c.latestPostText
  const text = draft ?? current?.body ?? c.template
  const check = c.channel ? checkPostText(text, platform, c.affiliateUrl) : null
  const unsaved = !current || normalizePostText(text) !== current.body

  async function save() {
    setBusy(true)
    setError("")
    const body = {
      deliverableId: c.schedule.deliverableId,
      platform,
      body: text,
    }
    try {
      const result = await api<{ postText: PostTextRecord }>(
        "/api/relay/post-texts",
        {
          body: { ...body, requestId: saveIds.current.for(body) },
        },
      )
      saveIds.current.settle()
      setSaved(result.postText)
      setDraft(null)
      onPrepared(`Post text version ${result.postText.version} saved.`)
    } catch (err) {
      if (!(err as { uncertain?: boolean }).uncertain) saveIds.current.settle()
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  async function prepare() {
    if (!current || !c.channel) return
    setBusy(true)
    setError("")
    const body = {
      scheduleId: c.schedule.id,
      expectedScheduleRevision: c.schedule.revision,
      postTextId: current.id,
      channelId: c.channel.id,
    }
    try {
      const result = await api<{ publication: { id: string } }>(
        "/api/relay/publications",
        {
          body: { ...body, requestId: prepareIds.current.for(body) },
        },
      )
      prepareIds.current.settle()
      onPrepared(
        `${c.productName}: DEMO package prepared and verified. Not published.`,
        result.publication.id,
      )
    } catch (err) {
      if (!(err as { uncertain?: boolean }).uncertain)
        prepareIds.current.settle()
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <article aria-labelledby={`${id}-title`} className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={`${id}-title`} tabIndex={-1} className="text-title">
          Prepare {c.productName}
        </h2>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Platform</dt>
        <dd>{PLATFORM_LABEL[c.schedule.platform]}</dd>
        <dt className="text-muted-foreground">Scheduled</dt>
        <dd>
          {formatInZone(c.schedule.scheduledAt, c.schedule.ownerTimeZone)} (
          {c.schedule.ownerTimeZone})
        </dd>
        <dt className="text-muted-foreground">Channel</dt>
        <dd>
          {c.channel
            ? `${c.channel.displayName} (mock, not connected)`
            : "None for this platform"}
        </dd>
        <dt className="text-muted-foreground">Affiliate link (frozen)</dt>
        <dd className="font-mono text-xs break-all">{c.affiliateUrl}</dd>
      </dl>
      {c.placement && (
        <p className="rounded-md border p-2 text-xs">
          <strong>Link placement:</strong> {c.placement.text}
        </p>
      )}
      {!c.eligible && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive"
        >
          <p className="font-medium">Not ready for a package</p>
          <ul className="list-disc pl-5">
            {c.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}

      {c.channel && (
        <div className="space-y-2">
          <label htmlFor={`${id}-text`} className="text-sm font-medium">
            Post text for {PLATFORM_LABEL[c.schedule.platform]}
          </label>
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            Starts from a fixed template (product name, disclosure, link
            pointer). Don&apos;t add claims, prices or testimonials. Save it to
            create an immutable version.
            {POST_TEXT_LIMITS[platform].titleMaxChars
              ? ` The first line becomes the title (≤ ${POST_TEXT_LIMITS[platform].titleMaxChars} characters).`
              : ""}
          </p>
          <textarea
            id={`${id}-text`}
            aria-describedby={`${id}-help ${id}-status`}
            className="min-h-40 w-full rounded-md border bg-background p-2 font-mono text-sm focus-visible:outline-2 focus-visible:outline-ring"
            value={text}
            onChange={(e) => setDraft(e.target.value)}
            disabled={!demo}
          />
          <div id={`${id}-status`} className="text-xs" aria-live="polite">
            {check && !check.ok ? (
              <ul className="list-disc pl-5 text-destructive">
                {check.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">
                Disclosure found{check?.ok ? ` (${check.disclosure})` : ""}.{" "}
                {current
                  ? unsaved
                    ? `Unsaved changes (saved version ${current.version}).`
                    : `Saved as version ${current.version}.`
                  : "Not saved yet."}
              </p>
            )}
          </div>
          {demo && (
            <Button
              variant="outline"
              onClick={save}
              disabled={busy || !check?.ok || !unsaved}
            >
              Save post text
            </Button>
          )}
        </div>
      )}

      {error && <ErrorNote text={error} />}
      {demo ? (
        <Confirm
          trigger={busy ? "Working…" : "Prepare package…"}
          title={`Prepare a DEMO package for ${c.productName}`}
          confirmLabel="Prepare package"
          disabled={busy || !c.eligible || !c.channel || !current || unsaved}
          onConfirm={prepare}
          description={
            <>
              <p>
                Relay rechecks the approval, Vera QA, the MP4 checksum and the
                schedule, then writes a verified package (video, post text
                version {current?.version ?? "—"}, manifest).
              </p>
              <p>Preparing a package is not publishing.</p>
            </>
          }
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          Package preparation runs only in the isolated demo environment.
        </p>
      )}
    </article>
  )
}
