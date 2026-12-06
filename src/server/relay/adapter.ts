import "server-only"

import { randomUUID } from "node:crypto"

import {
  SIMULATED_LABEL,
  type ChannelAccount,
  type ConnectionMode,
  type RelayPlatform,
} from "@/lib/relay/types"

/**
 * The publishing adapter boundary (DV-007B1).
 *
 * The Relay workflow (prepare → verify → export → publish step → record)
 * only talks to this interface, so a future official integration can be
 * added as another adapter without changing the workflow. Each real
 * adapter will need its own security, OAuth, permission, platform-review
 * and production-publishing approval; none exists yet.
 *
 * DV-007B1 implements only MockPublishingAdapter. It performs no I/O at
 * all: no network, no files, no browser. It returns a synthetic reference
 * that can never be mistaken for a platform post id.
 */

/** What an adapter receives: a package Relay has just re-verified. */
export interface VerifiedPackage {
  publicationId: string
  platform: RelayPlatform
  channel: ChannelAccount
  manifestSha256: string
  /** Absolute paths inside the package folder (already checksum-verified). */
  files: { video: string; postText: string; manifest: string }
}

export type PublishOutcome = {
  kind: "simulated"
  /** DEMO-SIM-<uuid>: synthetic, never a platform id, never a URL. */
  reference: string
  label: typeof SIMULATED_LABEL
}

/** Options for one publish step. */
export interface PublishOptions {
  /**
   * Mock adapter only: make this simulated posting attempt fail, so the
   * demo can show failure feedback and a safe retry. Real adapters ignore
   * it (their failures are real).
   */
  demoFailure?: boolean
}

/**
 * A publish step that failed. The package doesn't change (the attempt is
 * logged in relay_publication_log from migration 0011) and a retry is safe.
 */
export class PublishFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PublishFailure"
  }
}

export interface PublishingAdapter {
  readonly mode: ConnectionMode
  readonly provider: RelayPlatform
  /** Whether this adapter can run its publish step at all. */
  readonly canPublish: boolean
  publish(
    pkg: VerifiedPackage,
    options?: PublishOptions,
  ): Promise<PublishOutcome>
}

export class MockPublishingAdapter implements PublishingAdapter {
  readonly mode = "mock" as const
  readonly canPublish = true
  constructor(readonly provider: RelayPlatform) {}

  async publish(
    pkg: VerifiedPackage,
    options: PublishOptions = {},
  ): Promise<PublishOutcome> {
    if (pkg.channel.connectionMode !== "mock" || pkg.platform !== this.provider)
      throw new Error("The mock adapter only simulates its own demo channel.")
    if (options.demoFailure)
      throw new PublishFailure(
        "The simulated posting step failed (demo failure).",
      )
    return {
      kind: "simulated",
      reference: `DEMO-SIM-${randomUUID()}`,
      label: SIMULATED_LABEL,
    }
  }
}

/**
 * The adapter for a channel. Only mock channels exist; anything else is
 * refused until a real integration is separately built and authorized.
 */
export function adapterFor(channel: ChannelAccount): PublishingAdapter {
  if (channel.connectionMode === "mock")
    return new MockPublishingAdapter(channel.provider)
  throw new Error(
    "Real publishing integrations aren't implemented. They need a separate, authorized connection flow.",
  )
}
