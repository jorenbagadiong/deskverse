import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"

import { RelayHistory } from "@/components/relay/relay-history"

export const metadata: Metadata = { title: "Relay history" }

export default function RelayHistoryPage() {
  return (
    <div className="mx-auto grid max-w-content gap-6 px-gutter py-section sm:px-gutter-lg">
      <header className="space-y-2">
        <h1 className="text-headline sm:text-display">
          Relay publication history
        </h1>
        <p className="text-muted-foreground">
          Every DEMO package ever prepared, with its full timeline: status
          changes, failed simulated attempts and package rebuilds. Read-only.
          Nothing here was ever published.
        </p>
        <p>
          <Link
            href="/relay"
            className="text-sm underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
          >
            Back to Relay
          </Link>
        </p>
      </header>
      <Suspense fallback={<p role="status">Loading history…</p>}>
        <RelayHistory />
      </Suspense>
    </div>
  )
}
