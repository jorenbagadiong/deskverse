"use client"

import Link from "next/link"
import { AlertCircle, ArrowUpRight, X } from "lucide-react"

import { StatusBadge } from "@/components/employees/status-badge"
import { Button } from "@/components/ui/button"
import { roleLine, type StatusCardModel } from "@/lib/office-status-card"
import { cn } from "@/lib/utils"

import { ModeTag } from "./mode-tag"
import { PixelPortrait } from "./pixel-portrait"

/**
 * The status card (DV-002C): pinned beside the selected employee and
 * following them while they walk (the canvas writes --card-x/--card-y each
 * frame); a bottom sheet on narrow screens. One at a time; Escape, the close
 * button or a click on empty floor closes it. It reads the same view-model
 * as the detail panel, so the two never disagree.
 */
export function StatusCard({
  model,
  updatedAt = null,
  ref,
  onClose,
}: {
  model: StatusCardModel
  /** Live mode: the last update's time, shown on the Live tag. */
  updatedAt?: string | null
  ref: React.Ref<HTMLElement>
  onClose: () => void
}) {
  const titleId = `status-card-${model.id}`
  return (
    <section
      ref={ref}
      role="region"
      aria-labelledby={titleId}
      data-status-card={model.id}
      className={cn(
        "absolute z-20 flex w-72 flex-col gap-3 rounded-2xl bg-card/95 p-3 text-card-foreground shadow-raised ring-1 ring-border backdrop-blur",
        // Pinned beside the employee (the canvas updates the position).
        "top-0 left-0 translate-x-(--card-x) translate-y-(--card-y)",
        // Bottom sheet on narrow screens.
        "max-sm:inset-x-2 max-sm:top-auto max-sm:bottom-2 max-sm:w-auto max-sm:translate-x-0 max-sm:translate-y-0",
      )}
    >
      <header className="flex items-start gap-2.5">
        <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface-sunken ring-1 ring-border">
          <PixelPortrait id={model.id} className="size-10" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="leading-tight font-semibold">
            {model.name}
          </h2>
          <p
            data-card-role=""
            className="truncate text-xs text-muted-foreground"
          >
            {roleLine(model)}
          </p>
          <StatusBadge status={model.status} className="mt-1" />
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Close ${model.name}'s status card`}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </header>

      {model.needsYou ? (
        <p className="flex items-start gap-2 rounded-lg bg-destructive/10 p-2 text-sm text-destructive ring-1 ring-destructive/30">
          <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {model.needsYou}
        </p>
      ) : null}

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            Right now
          </h3>
          <ModeTag mode={model.mode} updatedAt={updatedAt} />
        </div>
        <p data-card-right-now="" className="text-sm">
          {model.rightNow}
        </p>
        <p data-card-location="" className="text-xs text-muted-foreground">
          {model.location}
        </p>
        {model.ticket ? (
          <Link
            href={model.ticket.href}
            data-card-ticket=""
            className="block truncate text-sm underline"
          >
            {model.ticket.reference} · {model.ticket.title}
          </Link>
        ) : model.mode === "demo" ? (
          <p className="text-xs text-muted-foreground">
            Demo data: no real ticket.
          </p>
        ) : null}
      </div>

      {model.progress ? (
        <div className="space-y-1">
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>{model.progress.label}</span>
            <span>
              {model.progress.count} / {model.progress.total}
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={model.progress.total}
            aria-valuenow={model.progress.count}
            className="h-1.5 overflow-hidden rounded-full bg-surface-sunken"
          >
            <div
              className="h-full bg-primary"
              style={{
                width: `${(model.progress.count / Math.max(1, model.progress.total)) * 100}%`,
              }}
            />
          </div>
        </div>
      ) : null}

      {model.recent.length > 0 ? (
        <div className="space-y-1">
          <h3 className="text-xs font-medium text-muted-foreground">Recent</h3>
          <ol className="space-y-1 text-xs">
            {model.recent.map((r) => (
              <li key={r.id} className="leading-snug">
                {r.message}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {model.links.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {model.links.map((l) => (
            <Button key={l.href} asChild size="sm" variant="outline">
              <Link href={l.href}>
                {l.label}
                <ArrowUpRight aria-hidden="true" />
              </Link>
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  )
}
