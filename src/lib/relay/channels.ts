import type { ChannelAccount, RelayPlatform } from "@/lib/relay/types"

/**
 * The three simulated channels of DV-007B1. They live in code, not in the
 * database: they hold no credentials, handles or profile URLs, and they are
 * the same on every installation. A real channel will be a different kind
 * of record, created through a future, separately authorized connection
 * flow (and a migration that widens the database's channel-mode check).
 */
export const DEMO_CHANNELS: readonly ChannelAccount[] = [
  {
    id: "demo-tiktok",
    provider: "tiktok",
    accountId: "demo-tiktok-0001",
    displayName: "TikTok — Demo Channel",
    connectionMode: "mock",
    connectionStatus: "not_connected",
    publishingMethod: "simulation",
    capabilities: ["package_export", "simulated_publish"],
  },
  {
    id: "demo-youtube-shorts",
    provider: "youtube_shorts",
    accountId: "demo-youtube-shorts-0001",
    displayName: "YouTube Shorts — Demo Channel",
    connectionMode: "mock",
    connectionStatus: "not_connected",
    publishingMethod: "simulation",
    capabilities: ["package_export", "simulated_publish"],
  },
  {
    id: "demo-instagram-reels",
    provider: "instagram_reels",
    accountId: "demo-instagram-reels-0001",
    displayName: "Instagram Reels — Demo Channel",
    connectionMode: "mock",
    connectionStatus: "not_connected",
    publishingMethod: "simulation",
    capabilities: ["package_export", "simulated_publish"],
  },
]

export function channelById(id: string): ChannelAccount | null {
  return DEMO_CHANNELS.find((c) => c.id === id) ?? null
}

export function channelForPlatform(platform: string): ChannelAccount | null {
  return DEMO_CHANNELS.find((c) => c.provider === platform) ?? null
}

export type { RelayPlatform }
