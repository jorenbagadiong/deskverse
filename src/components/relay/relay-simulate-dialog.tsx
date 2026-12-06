"use client"

import { useId, useState } from "react"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import type {
  ChannelAccount,
  PostTextRecord,
  PublicationRecord,
} from "@/lib/relay/types"
import {
  ATTENTION_LABEL,
  DEMO_NOTES_MAX,
  checkDemoNotes,
} from "@/lib/relay/types"
import { PLATFORM_LABEL } from "@/lib/tickets/types"
import { formatInZone } from "@/lib/tempo/ui"

export interface Readiness {
  approval: {
    eligible: boolean
    current: boolean
    kind: string | null
    requiredOwnerActions: string[]
  }
  schedule: {
    status: string
    revision: number
    pinnedRevision: number
    invalidationReason: string | null
    scheduledAt: string
    ownerTimeZone: string
  }
  postTextIntact: boolean
  wouldFlag: keyof typeof ATTENTION_LABEL | null
  valid: boolean
}

/**
 * The explicit confirmation step of a simulated posting (DV-007B2). It
 * shows everything the server re-checks, then asks the owner to confirm
 * that the simulated posting step was completed. Nothing here is a real
 * post; notes are synthetic demo evidence.
 */
export function SimulateDialog({
  publication: p,
  postText,
  channel,
  readiness,
  integrityOk,
  mockLabel,
  simulatedLabel,
  busy,
  onSubmit,
}: {
  publication: PublicationRecord
  postText: PostTextRecord
  channel: ChannelAccount | null
  readiness: Readiness
  integrityOk: boolean
  mockLabel: string
  simulatedLabel: string
  busy: boolean
  onSubmit: (input: { notes: string; demoFailure: boolean }) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [notes, setNotes] = useState("")
  const [demoFailure, setDemoFailure] = useState(false)
  const notesCheck = checkDemoNotes(notes)
  const ready = readiness.valid && integrityOk
  const approvalText =
    readiness.approval.current && readiness.approval.eligible
      ? "Current human approval — eligible"
      : readiness.approval.requiredOwnerActions.join(" ") ||
        "The pinned approval is no longer current."

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setConfirmed(false)
          setDemoFailure(false)
        }
      }}
    >
      <AlertDialogTrigger asChild>
        <Button disabled={busy}>Review and simulate…</Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-h-[90dvh] overflow-auto sm:max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>
            Confirm the simulated posting step
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-sm">
              <p>
                This records a DEMO outcome on a mock channel. No social network
                is contacted and nothing is posted. The result will read{" "}
                <strong>{simulatedLabel}</strong>.
              </p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-foreground">
                <dt className="text-muted-foreground">Video</dt>
                <dd className="break-all">
                  {p.display?.productName ?? "Video"} · version{" "}
                  {p.deliverableVersion} · SHA-256{" "}
                  {p.deliverableSha256.slice(0, 16)}…
                </dd>
                <dt className="text-muted-foreground">Channel</dt>
                <dd>
                  {channel?.displayName ?? p.channelId}{" "}
                  <span className="rounded border border-dashed border-amber-600/60 px-1 text-[0.7rem] font-semibold whitespace-nowrap text-amber-800 dark:text-amber-200">
                    {mockLabel}
                  </span>
                </dd>
                <dt className="text-muted-foreground">Platform</dt>
                <dd>{PLATFORM_LABEL[p.platform]}</dd>
                <dt className="text-muted-foreground">Scheduled</dt>
                <dd>
                  {formatInZone(
                    readiness.schedule.scheduledAt,
                    readiness.schedule.ownerTimeZone,
                  )}{" "}
                  ({readiness.schedule.ownerTimeZone})
                </dd>
                <dt className="text-muted-foreground">Approval</dt>
                <dd
                  className={
                    readiness.approval.current && readiness.approval.eligible
                      ? ""
                      : "text-destructive"
                  }
                >
                  {approvalText}
                </dd>
                <dt className="text-muted-foreground">Package</dt>
                <dd className={integrityOk ? "" : "text-destructive"}>
                  {integrityOk
                    ? "Verified: all files match the manifest"
                    : "Files don't match the manifest"}
                </dd>
                <dt className="text-muted-foreground">Post text</dt>
                <dd
                  className={readiness.postTextIntact ? "" : "text-destructive"}
                >
                  Version {postText.version} · disclosure “{postText.disclosure}
                  ”{readiness.postTextIntact ? "" : " · no longer valid"}
                </dd>
                <dt className="text-muted-foreground">Affiliate link</dt>
                <dd className="font-mono text-xs break-all">
                  {p.affiliateUrl}
                </dd>
              </dl>
              <pre className="max-h-32 overflow-auto rounded-md border bg-muted/40 p-2 text-xs whitespace-pre-wrap text-foreground">
                {postText.body}
              </pre>
              {readiness.wouldFlag && (
                <p
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-destructive"
                >
                  Blocked: {ATTENTION_LABEL[readiness.wouldFlag]} Recording now
                  would mark this package Needs Attention instead.
                </p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-3 text-sm">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>
              I completed the simulated posting step for this DEMO channel. I
              understand nothing was actually published.
            </span>
          </label>
          <div className="grid gap-1">
            <label htmlFor={`${id}-notes`}>Demo notes (optional)</label>
            <textarea
              id={`${id}-notes`}
              aria-describedby={`${id}-notes-help`}
              className="min-h-16 w-full rounded-md border bg-background p-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
              value={notes}
              maxLength={DEMO_NOTES_MAX + 50}
              onChange={(e) => setNotes(e.target.value)}
            />
            <span
              id={`${id}-notes-help`}
              className={`text-xs ${notesCheck.ok ? "text-muted-foreground" : "text-destructive"}`}
            >
              {notesCheck.ok
                ? `Synthetic demo evidence, not proof of a post. No links. ${[...notes.trim()].length}/${DEMO_NOTES_MAX}`
                : notesCheck.problem}
            </span>
          </div>
          <label className="flex items-start gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={demoFailure}
              onChange={(e) => setDemoFailure(e.target.checked)}
            />
            <span>
              Demo test: make this simulated posting attempt fail (the failed
              attempt is logged, the package stays exported, and you can retry).
            </span>
          </label>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <Button
            disabled={busy || !confirmed || !notesCheck.ok || !ready}
            onClick={() => {
              setOpen(false)
              onSubmit({
                notes: notesCheck.ok ? notesCheck.notes : "",
                demoFailure,
              })
            }}
          >
            Record simulated outcome
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
