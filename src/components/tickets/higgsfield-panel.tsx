"use client"

import { useState } from "react"
import { Check, Copy, Clapperboard } from "lucide-react"

import { Button } from "@/components/ui/button"
import type { HiggsfieldPlan } from "@/lib/quill/higgsfield"

/**
 * The Higgsfield shot list of a Quill script (Higgsfield workflow). The
 * owner copies each part into Higgsfield by hand; nothing is sent
 * anywhere. All text is rendered as plain (escaped) text.
 */

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      aria-label={`Copy ${label}`}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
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
      {copied ? "Copied" : "Copy"}
    </Button>
  )
}

function Block({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <h6 className="font-semibold">{title}</h6>
        <CopyButton text={text} label={title.toLowerCase()} />
      </div>
      <p className="break-words whitespace-pre-line text-muted-foreground">
        {text}
      </p>
    </div>
  )
}

export function HiggsfieldPanel({ plan }: { plan: HiggsfieldPlan }) {
  return (
    <section
      aria-label="Higgsfield shot list"
      data-testid="script-higgsfield"
      className="flex flex-col gap-3 rounded-md p-3 text-xs ring-1 ring-border"
    >
      <h5 className="flex items-center gap-2 text-sm font-semibold">
        <Clapperboard aria-hidden="true" className="size-4" />
        Higgsfield shot list · {plan.aspectRatio} · about {plan.totalSeconds} s
      </h5>
      <ol className="list-decimal pl-5 text-muted-foreground">
        {plan.ownerSteps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      <Block title="Style" text={plan.style} />
      <Block title="Avoid (negative prompt)" text={plan.avoid} />
      <ol aria-label="Shots" className="flex flex-col gap-2">
        {plan.shots.map((shot) => (
          <li
            key={shot.sceneId}
            className="flex flex-col gap-1 rounded-md p-2 ring-1 ring-border"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">
                Shot {shot.order} · {shot.durationSeconds} s · {shot.camera}
              </span>
              <CopyButton
                text={`${shot.prompt} ${shot.camera}`}
                label={`shot ${shot.order} prompt`}
              />
            </div>
            <p className="break-words">{shot.prompt}</p>
            <p className="break-words text-muted-foreground">
              Voiceover: {shot.voiceover} · Subtitle: {shot.caption}
            </p>
          </li>
        ))}
      </ol>
      <Block title="Post caption" text={plan.postCaption} />
    </section>
  )
}
