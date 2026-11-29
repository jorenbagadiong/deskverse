import type { Metadata } from "next"

import { TempoScheduler } from "@/components/schedule/tempo-scheduler"

export const metadata: Metadata = { title: "Schedule" }

export default function SchedulePage() {
  return (
    <div className="mx-auto grid max-w-content gap-6 px-gutter py-section sm:px-gutter-lg">
      <header className="space-y-2">
        <h1 className="text-headline sm:text-display">Tempo Schedule</h1>
        <p className="text-muted-foreground">
          Plan approved videos into publishing slots. Scheduled never means
          Published: a due video waits for the future Relay step.
        </p>
      </header>
      <TempoScheduler />
    </div>
  )
}
