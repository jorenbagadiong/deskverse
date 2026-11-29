import type { Metadata } from "next"

import { RelayWorkspace } from "@/components/relay/relay-workspace"

export const metadata: Metadata = { title: "Relay" }

export default function RelayPage() {
  return (
    <div className="mx-auto grid max-w-content gap-6 px-gutter py-section sm:px-gutter-lg">
      <header className="space-y-2">
        <h1 className="text-headline sm:text-display">Relay Publishing</h1>
        <p className="text-muted-foreground">
          Prepare verified export packages for scheduled, approved videos.
          Channels are simulated demo channels: nothing is ever published, and a
          simulation is always labelled SIMULATED — NOT ACTUALLY PUBLISHED.
        </p>
      </header>
      <RelayWorkspace />
    </div>
  )
}
