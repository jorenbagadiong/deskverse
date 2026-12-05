"use client"

import { useEffect, useRef } from "react"

import {
  isOfficeLiveState,
  pollDecision,
  POLL_MS,
  type OfficeLiveState,
  type PollOutcome,
} from "@/lib/office-live-state"

export const OFFICE_STATE_ENDPOINT = "/api/office/state"

/** One request to the office endpoint, as an outcome (never throws, never logs). */
async function fetchOfficeState(signal: AbortSignal): Promise<PollOutcome> {
  const response = await fetch(OFFICE_STATE_ENDPOINT, {
    cache: "no-store",
    headers: { accept: "application/json" },
    signal,
  })
  if (response.ok) {
    const body: unknown = await response.json().catch(() => null)
    return isOfficeLiveState(body)
      ? { kind: "ok", state: body }
      : { kind: "failed" }
  }
  if (response.status === 503) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown
    } | null
    return {
      kind: "unavailable",
      error: typeof body?.error === "string" ? body.error : null,
    }
  }
  return { kind: "failed" }
}

/**
 * Live mode's poll (DV-002C Phase 2): about every 5 s, only while `active`
 * and the page is visible (a hidden tab aborts the request in flight and
 * stops; showing it again polls at once). A database outage means "use
 * Demo" straight away; other failures do after three in a row. Nothing is
 * written to the console.
 */
export function useOfficeLivePoll({
  active,
  onState,
  onFallback,
}: {
  active: boolean
  onState: (state: OfficeLiveState) => void
  onFallback: (reason: string) => void
}) {
  const callbacks = useRef({ onState, onFallback })
  useEffect(() => {
    callbacks.current = { onState, onFallback }
  })

  useEffect(() => {
    if (!active) return
    let stopped = false
    let failures = 0
    let timer: number | undefined
    let controller: AbortController | null = null

    const schedule = () => {
      if (stopped || document.hidden || timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        void poll()
      }, POLL_MS)
    }

    const poll = async () => {
      if (stopped || document.hidden || controller) return
      const current = new AbortController()
      controller = current
      let outcome: PollOutcome
      try {
        outcome = await fetchOfficeState(current.signal)
      } catch {
        outcome = { kind: "failed" }
      }
      controller = null
      // Hidden or switched off mid-request: not a failure, just stop.
      if (stopped || current.signal.aborted) return
      const decision = pollDecision(outcome, failures)
      failures = decision.failures
      if (outcome.kind === "ok") callbacks.current.onState(outcome.state)
      if (decision.fallback) {
        stopped = true
        callbacks.current.onFallback(decision.fallback)
        return
      }
      schedule()
    }

    const onVisibility = () => {
      if (document.hidden) {
        window.clearTimeout(timer)
        timer = undefined
        controller?.abort()
        controller = null
      } else void poll()
    }

    document.addEventListener("visibilitychange", onVisibility)
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      controller?.abort()
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [active])
}
