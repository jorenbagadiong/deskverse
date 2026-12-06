import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"

import { describe, expect, it } from "vitest"

import { summarizeRelayBackup, parseCopy } from "@/lib/relay/backup-summary"
import {
  buildManifest,
  manifestRecordOf,
  type ManifestInput,
} from "@/lib/relay/manifest"
import {
  NO_PREPARATION_RECORD,
  planRebuild,
  rebuildVerdict,
  type RebuildFacts,
} from "@/lib/relay/rebuild"
import { LINK_PLACEMENT } from "@/lib/relay/text"
import { MOCK_ACCOUNT_LABEL } from "@/lib/relay/types"

/**
 * Manifest determinism and the rebuild decision rules (DV-007B3), without
 * a database: the same inputs must always give the same bytes, and the
 * dry run, the button and the backup report must agree on what is
 * rebuildable.
 */

const INPUT: ManifestInput = {
  publicationId: "11111111-1111-4111-8111-111111111111",
  preparedAt: "2026-12-05T10:15:30.123Z",
  channel: {
    id: "demo-tiktok",
    provider: "demo",
    displayName: "Demo TikTok",
    connectionMode: "mock",
  },
  platform: "tiktok",
  schedule: {
    id: "22222222-2222-4222-8222-222222222222",
    revision: 3,
    scheduledAt: "2026-12-07T09:00:00.000Z",
    ownerTimeZone: "Europe/Amsterdam",
    quotaDate: "2026-12-07",
  },
  ticket: {
    id: "33333333-3333-4333-8333-333333333333",
    number: 12,
    title: "Cordless kettle review",
  },
  product: { id: "44444444-4444-4444-8444-444444444444", name: "SteelBoil" },
  deliverable: {
    id: "55555555-5555-4555-8555-555555555555",
    version: 2,
    sha256: "a".repeat(64),
    bytes: 4096,
  },
  review: {
    id: "66666666-6666-4666-8666-666666666666",
    version: 4,
    checksum: "b".repeat(64),
  },
  decisionId: "77777777-7777-4777-8777-777777777777",
  postText: {
    id: "88888888-8888-4888-8888-888888888888",
    version: 1,
    checksum: "c".repeat(64),
    disclosure: "#ad",
  },
  affiliateUrl: "https://example.test/aff/steelboil",
}

/**
 * The manifest as B1/B2 built it inline, frozen here so a refactor can't
 * silently reorder keys (which would change every package checksum).
 */
function legacyManifest(i: ManifestInput) {
  const placement = LINK_PLACEMENT[i.platform]
  return {
    format: "deskverse-relay-package",
    formatVersion: 1,
    demo: true,
    notice: `DEMO package for a simulated channel (${MOCK_ACCOUNT_LABEL}). Preparing or downloading it is not publishing.`,
    publicationId: i.publicationId,
    preparedAt: i.preparedAt,
    channel: {
      id: i.channel.id,
      provider: i.channel.provider,
      displayName: i.channel.displayName,
      connectionMode: i.channel.connectionMode,
    },
    platform: i.platform,
    schedule: {
      id: i.schedule.id,
      revision: i.schedule.revision,
      scheduledAt: i.schedule.scheduledAt,
      ownerTimeZone: i.schedule.ownerTimeZone,
      quotaDate: i.schedule.quotaDate,
    },
    ticket: { id: i.ticket.id, number: i.ticket.number, title: i.ticket.title },
    product: { id: i.product.id, name: i.product.name },
    deliverable: {
      id: i.deliverable.id,
      version: i.deliverable.version,
      sha256: i.deliverable.sha256,
      bytes: i.deliverable.bytes,
    },
    review: {
      id: i.review.id,
      version: i.review.version,
      checksum: i.review.checksum,
    },
    decision: { id: i.decisionId },
    postText: {
      id: i.postText.id,
      version: i.postText.version,
      checksum: i.postText.checksum,
      disclosure: i.postText.disclosure,
    },
    affiliate: {
      url: i.affiliateUrl,
      placement: placement.text,
      placementVerified: placement.verified,
    },
    videoDisclosure:
      "The video shows Pixel's affiliate disclosure on every scene.",
  }
}

const text = (m: Record<string, unknown>) => JSON.stringify(m, null, 2) + "\n"

describe("manifest determinism", () => {
  it("is a pure function: the same inputs give the same bytes, every time", () => {
    const a = text(buildManifest(INPUT))
    for (let i = 0; i < 5; i++) expect(text(buildManifest(INPUT))).toBe(a)
    // A deep copy of the inputs changes nothing.
    expect(text(buildManifest(structuredClone(INPUT)))).toBe(a)
  })

  it("matches the original B1/B2 construction exactly (same key order, same bytes)", () => {
    expect(JSON.stringify(buildManifest(INPUT))).toBe(
      JSON.stringify(legacyManifest(INPUT)),
    )
    expect(Object.keys(buildManifest(INPUT))).toEqual([
      "format",
      "formatVersion",
      "demo",
      "notice",
      "publicationId",
      "preparedAt",
      "channel",
      "platform",
      "schedule",
      "ticket",
      "product",
      "deliverable",
      "review",
      "decision",
      "postText",
      "affiliate",
      "videoDisclosure",
    ])
  })

  it("every input changes the bytes, so the checksum pins them all", () => {
    const base = text(buildManifest(INPUT))
    const variants: ManifestInput[] = [
      { ...INPUT, preparedAt: "2026-12-05T10:15:30.124Z" },
      { ...INPUT, schedule: { ...INPUT.schedule, revision: 4 } },
      { ...INPUT, schedule: { ...INPUT.schedule, quotaDate: "2026-12-08" } },
      {
        ...INPUT,
        deliverable: { ...INPUT.deliverable, sha256: "d".repeat(64) },
      },
      { ...INPUT, review: { ...INPUT.review, checksum: "e".repeat(64) } },
      { ...INPUT, decisionId: "99999999-9999-4999-8999-999999999999" },
      { ...INPUT, postText: { ...INPUT.postText, checksum: "f".repeat(64) } },
    ]
    for (const v of variants) expect(text(buildManifest(v))).not.toBe(base)
  })

  it("has a stable golden checksum (changing it would invalidate every package)", () => {
    const sha = createHash("sha256")
      .update(text(buildManifest(INPUT)))
      .digest("hex")
    expect(sha).toBe(
      "a478b9a21aff4feb7e9bbc16b7336c96935da68c5a462875ee7989e48835cf0d",
    )
  })
})

describe("the recorded preparation inputs", () => {
  const ok = {
    manifestInputs: {
      preparedAt: "2026-12-05T10:15:30.123Z",
      ownerTimeZone: "Europe/Amsterdam",
      quotaDate: "2026-12-07",
    },
  }

  it("reads a well-formed record", () => {
    expect(manifestRecordOf(ok)).toEqual(ok.manifestInputs)
  })

  it.each([
    ["no details", null],
    ["a B2-era prepared event", { from: null }],
    ["not an object", { manifestInputs: "x" }],
    [
      "a non-canonical time",
      { manifestInputs: { ...ok.manifestInputs, preparedAt: "2026-12-05" } },
    ],
    [
      "an impossible time",
      {
        manifestInputs: {
          ...ok.manifestInputs,
          preparedAt: "2026-13-45T00:00:00.000Z",
        },
      },
    ],
    [
      "a bad quota date",
      { manifestInputs: { ...ok.manifestInputs, quotaDate: "12/07/2026" } },
    ],
    [
      "a missing zone",
      { manifestInputs: { ...ok.manifestInputs, ownerTimeZone: undefined } },
    ],
  ])("refuses %s", (_name, details) => {
    expect(manifestRecordOf(details)).toBeNull()
  })
})

const facts = (over: Partial<RebuildFacts> = {}): RebuildFacts => ({
  id: "p1",
  status: "exported",
  files: "missing",
  hasPreparationRecord: true,
  pinProblems: [],
  ...over,
})

describe("rebuild decision rules", () => {
  it("rebuilds only when files are gone and every pin verifies", () => {
    expect(rebuildVerdict(facts())).toEqual({ action: "rebuild" })
    expect(rebuildVerdict(facts({ files: "damaged" }))).toEqual({
      action: "rebuild",
    })
    for (const status of ["prepared", "simulated", "retracted"] as const)
      expect(rebuildVerdict(facts({ status }))).toEqual({ action: "rebuild" })
  })

  it("skips intact packages and packages that need attention", () => {
    expect(rebuildVerdict(facts({ files: "intact" }))).toEqual({
      action: "skip",
      reason: "intact",
    })
    expect(rebuildVerdict(facts({ status: "needs_attention" }))).toEqual({
      action: "skip",
      reason: "needs_attention",
    })
    // Even intact: needs_attention is reported as such.
    expect(
      rebuildVerdict(facts({ status: "needs_attention", files: "intact" })),
    ).toEqual({ action: "skip", reason: "needs_attention" })
  })

  it("can't rebuild without a preparation record, or with a broken pin", () => {
    expect(rebuildVerdict(facts({ hasPreparationRecord: false }))).toEqual({
      action: "unrecoverable",
      problems: [NO_PREPARATION_RECORD],
    })
    expect(
      rebuildVerdict(facts({ pinProblems: ["The video changed."] })),
    ).toEqual({ action: "unrecoverable", problems: ["The video changed."] })
    // Both problems are reported together.
    expect(
      rebuildVerdict(
        facts({ hasPreparationRecord: false, pinProblems: ["x", "y"] }),
      ),
    ).toEqual({
      action: "unrecoverable",
      problems: [NO_PREPARATION_RECORD, "x", "y"],
    })
  })

  it("the dry run plans every package and counts each outcome", () => {
    const plan = planRebuild([
      facts({ id: "a" }),
      facts({ id: "b", files: "intact" }),
      facts({ id: "c", status: "needs_attention" }),
      facts({ id: "d", hasPreparationRecord: false }),
      facts({ id: "e", status: "simulated" }),
    ])
    expect(plan.counts).toEqual({
      total: 5,
      rebuild: 2,
      unrecoverable: 1,
      intact: 1,
      needsAttention: 1,
    })
    expect(plan.entries.map((e) => [e.id, e.verdict.action])).toEqual([
      ["a", "rebuild"],
      ["b", "skip"],
      ["c", "skip"],
      ["d", "unrecoverable"],
      ["e", "rebuild"],
    ])
    expect(planRebuild([]).counts.total).toBe(0)
  })
})

describe("the backup's Relay summary", () => {
  const copy = `COPY public.relay_publications (id, status, deliverable_sha256) FROM stdin;
p1\texported\t${"a".repeat(64)}
p2\tneeds_attention\t${"a".repeat(64)}
p3\tsimulated\t${"b".repeat(64)}
p4\tprepared\t${"a".repeat(64)}
\\.

COPY public.other (x) FROM stdin;
1
\\.
`

  it("parses COPY output, including NULLs and escapes", () => {
    expect(parseCopy(copy, "relay_publications")).toHaveLength(4)
    expect(parseCopy(copy, "relay_publications")[0]).toMatchObject({
      id: "p1",
      status: "exported",
    })
    expect(parseCopy(copy, "missing_table")).toEqual([])
    const rows = parseCopy(
      "COPY public.t (a, b) FROM stdin;\nx\\ty\t\\N\n\\.\n",
      "t",
    )
    expect(rows).toEqual([{ a: "x\ty", b: null }])
  })

  it("counts rebuildable and not rebuildable packages, with reasons", () => {
    const publications = parseCopy(copy, "relay_publications")
    const prepared = (id: string) => ({
      publication_id: id,
      kind: "prepared",
      revision: "1",
      details: JSON.stringify({
        manifestInputs: {
          preparedAt: "2026-12-05T10:15:30.123Z",
          ownerTimeZone: "UTC",
          quotaDate: "2026-12-07",
        },
      }),
    })
    const summary = summarizeRelayBackup({
      publications,
      // p1 and p2 have records; p3 has none (B2 era); p4 has one.
      events: [prepared("p1"), prepared("p2"), prepared("p4")],
      // p3's video isn't in the backup either; p4's is.
      videoSha256: new Set(["a".repeat(64)]),
      logEntries: 3,
    })
    expect(summary).toEqual({
      present: true,
      packages: 4,
      rebuildable: 2,
      notRebuildable: 2,
      logEntries: 3,
      reasons: { "needs attention": 1, "no preparation record": 1 },
    })
    const missingVideo = summarizeRelayBackup({
      publications,
      events: [prepared("p1"), prepared("p3")],
      videoSha256: new Set(),
      logEntries: null,
    })
    expect(missingVideo.reasons["video not in the backup"]).toBe(2)
    expect(missingVideo.logEntries).toBeNull()
  })
})

describe("rebuildPackage never leaves a half-built package", () => {
  it("a checksum mismatch discards the build and leaves the old folder untouched", async () => {
    const { rebuildPackage, packagesRoot, PackageError } =
      await import("@/server/relay/package")
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-rebuild-"))
    try {
      const dir = path.join(packagesRoot(root), INPUT.publicationId)
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(path.join(dir, "post.txt"), "old")
      const video = Buffer.from("not really an mp4")
      const mp4Path = path.join(root, "video.mp4")
      await fs.writeFile(mp4Path, video)
      const input = {
        publicationId: INPUT.publicationId,
        manifest: buildManifest({
          ...INPUT,
          deliverable: {
            ...INPUT.deliverable,
            sha256: createHash("sha256").update(video).digest("hex"),
            bytes: video.length,
          },
        }),
        mp4Path,
        mp4Sha256: createHash("sha256").update(video).digest("hex"),
        mp4Bytes: video.length,
        postText: "Post text",
      }
      const error = await rebuildPackage(root, input, "0".repeat(64)).catch(
        (e: unknown) => e,
      )
      expect(error).toBeInstanceOf(PackageError)
      expect((error as { code: string }).code).toBe("package_mismatch")
      expect(await fs.readFile(path.join(dir, "post.txt"), "utf8")).toBe("old")
      expect(await fs.readdir(dir)).toEqual(["post.txt"])
      expect(
        (await fs.readdir(packagesRoot(root))).filter((n) =>
          n.includes("partial"),
        ),
      ).toEqual([])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("the right checksum replaces the folder with byte-identical files", async () => {
    const { buildPackage, rebuildPackage, packagesRoot } =
      await import("@/server/relay/package")
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-rebuild-"))
    try {
      const video = Buffer.from("not really an mp4")
      const mp4Path = path.join(root, "video.mp4")
      await fs.writeFile(mp4Path, video)
      const sha = createHash("sha256").update(video).digest("hex")
      const input = {
        publicationId: INPUT.publicationId,
        manifest: buildManifest({
          ...INPUT,
          deliverable: {
            ...INPUT.deliverable,
            sha256: sha,
            bytes: video.length,
          },
        }),
        mp4Path,
        mp4Sha256: sha,
        mp4Bytes: video.length,
        postText: "Post text",
      }
      const built = await buildPackage(root, input)
      const dir = path.join(packagesRoot(root), INPUT.publicationId)
      const read = async () =>
        Object.fromEntries(
          await Promise.all(
            (await fs.readdir(dir))
              .sort()
              .map(async (n) => [
                n,
                (await fs.readFile(path.join(dir, n))).toString("base64"),
              ]),
          ),
        )
      const before = await read()
      await fs.rm(dir, { recursive: true })
      const again = await rebuildPackage(root, input, built.manifestSha256)
      expect(again.manifestSha256).toBe(built.manifestSha256)
      expect(await read()).toEqual(before)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
