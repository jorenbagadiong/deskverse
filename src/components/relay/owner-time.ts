"use client"

import { formatInZone } from "@/lib/tempo/ui"

import { useQuery } from "../schedule/shared"

/**
 * The owner's time zone — the one Tempo's schedules use — for every Relay
 * time on screen. The API keeps sending ISO instants; only display changes.
 * `null` while loading; "UTC" only when Tempo has no saved settings yet.
 */
export function useOwnerTimeZone(): string | null {
  const result = useQuery<{ settings: { ownerTimeZone: string } | null }>(
    "/api/schedule/preferences",
    0,
  )
  if (!result.data && !result.error) return null
  return result.data?.settings?.ownerTimeZone ?? "UTC"
}

/** "Tue, Jan 5, 2027, 10:00 (Asia/Manila)" — Tempo's format plus the zone. */
export function relayTime(iso: string, timeZone: string | null): string {
  return timeZone ? `${formatInZone(iso, timeZone)} (${timeZone})` : "…"
}
