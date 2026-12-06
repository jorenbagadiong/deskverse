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
import type { ChannelAccount, PublicationRecord } from "@/lib/relay/types"
import {
  PUBLICATION_STATUS_LABEL,
  RETRACTED_LABEL,
  RETRACTED_SIMULATED_LABEL,
  RETRACTION_REASON_MAX,
  checkRetractionReason,
} from "@/lib/relay/types"

/**
 * The explicit confirmation step of a retraction (DV-007B3). Retracting
 * is final: it ends this DEMO package and records the owner's reason. It
 * never contacts a social network (nothing was ever published) and never
 * touches the Tempo schedule.
 */
export function RetractDialog({
  publication: p,
  channel,
  busy,
  onSubmit,
}: {
  publication: PublicationRecord
  channel: ChannelAccount | null
  busy: boolean
  onSubmit: (reason: string) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [reason, setReason] = useState("")
  const check = checkRetractionReason(reason)
  const result = p.simulationRef ? RETRACTED_SIMULATED_LABEL : RETRACTED_LABEL

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setConfirmed(false)
          setReason("")
        }
      }}
    >
      <AlertDialogTrigger asChild>
        <Button variant="outline" disabled={busy}>
          Retract package…
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-h-[90dvh] overflow-auto sm:max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>Retract this DEMO package?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-sm">
              <p>
                Retracting is final. It can&apos;t be undone, and the package
                can&apos;t be exported or simulated afterwards. Nothing was ever
                published and no social network is contacted. The result will
                read <strong>{result}</strong>.
              </p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-foreground">
                <dt className="text-muted-foreground">Video</dt>
                <dd className="break-all">
                  {p.display?.productName ?? "Video"} · version{" "}
                  {p.deliverableVersion}
                </dd>
                <dt className="text-muted-foreground">Channel</dt>
                <dd>{channel?.displayName ?? p.channelId} (mock)</dd>
                <dt className="text-muted-foreground">Status now</dt>
                <dd>{PUBLICATION_STATUS_LABEL[p.status]}</dd>
              </dl>
              <p className="text-xs text-muted-foreground">
                Your Tempo schedule is not changed. The package files may stay
                on disk, but they can no longer be downloaded.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-3 text-sm">
          <div className="grid gap-1">
            <label htmlFor={`${id}-reason`}>Why are you retracting it?</label>
            <textarea
              id={`${id}-reason`}
              aria-describedby={`${id}-reason-help`}
              aria-invalid={reason !== "" && !check.ok}
              className="min-h-20 w-full rounded-md border bg-background p-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
              value={reason}
              maxLength={RETRACTION_REASON_MAX + 50}
              onChange={(e) => setReason(e.target.value)}
            />
            <span
              id={`${id}-reason-help`}
              className={`text-xs ${reason === "" || check.ok ? "text-muted-foreground" : "text-destructive"}`}
            >
              {reason === "" || check.ok
                ? `Required. Plain text, no links. ${[...reason.trim()].length}/${RETRACTION_REASON_MAX}`
                : check.problem}
            </span>
          </div>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>
              I understand this is final and that nothing was actually
              published.
            </span>
          </label>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={busy || !confirmed || !check.ok}
            onClick={() => {
              if (!check.ok) return
              setOpen(false)
              onSubmit(check.reason)
            }}
          >
            Retract package
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
