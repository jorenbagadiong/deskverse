import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  DEMO_CHANNELS,
  channelById,
  channelForPlatform,
} from "@/lib/relay/channels"
import {
  LINK_PLACEMENT,
  TEMPLATE_DISCLOSURE,
  checkPostText,
  postTemplate,
} from "@/lib/relay/text"
import {
  MOCK_ACCOUNT_LABEL,
  PUBLICATION_STATUSES,
  RELAY_PLATFORMS,
  SIMULATED_LABEL,
  SIMULATION_REF,
  checkDemoNotes,
} from "@/lib/relay/types"
import {
  MockPublishingAdapter,
  PublishFailure,
  adapterFor,
} from "@/server/relay/adapter"
import { relayMode } from "@/server/relay/demo"
import {
  PackageError,
  buildPackage,
  packageFile,
  packagesRoot,
  verifyPackage,
} from "@/server/relay/package"

/**
 * Relay (DV-007B1) without a database: channels, the mock adapter (and
 * its total absence of network access), post-text rules, demo-mode gating
 * and the package builder.
 */

const URL_OK = "https://shop.example.com/kettle?ref=aff123"
const sha = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex")

describe("demo channels", () => {
  it("are exactly three simulated channels with synthetic ids and no credentials", () => {
    expect(DEMO_CHANNELS.map((c) => c.provider).sort()).toEqual(
      [...RELAY_PLATFORMS].sort(),
    )
    for (const c of DEMO_CHANNELS) {
      expect(c.id).toMatch(/^demo-[a-z-]+$/)
      expect(c.accountId).toMatch(/^demo-/)
      expect(c.displayName).toMatch(/— Demo Channel$/)
      expect(c.connectionMode).toBe("mock")
      expect(c.connectionStatus).toBe("not_connected")
      expect(c.publishingMethod).toBe("simulation")
      // No handles, URLs, tokens or passwords anywhere in the record.
      expect(Object.keys(c).sort()).toEqual(
        [
          "accountId",
          "capabilities",
          "connectionMode",
          "connectionStatus",
          "displayName",
          "id",
          "provider",
          "publishingMethod",
        ].sort(),
      )
      expect(JSON.stringify(c)).not.toMatch(/https?:|@|token|password|secret/i)
    }
    expect(MOCK_ACCOUNT_LABEL).toBe("MOCK ACCOUNT — NOT CONNECTED")
    expect(channelById("demo-tiktok")?.provider).toBe("tiktok")
    expect(channelForPlatform("other")).toBeNull()
  })

  it("never has a real 'published' status", () => {
    expect(PUBLICATION_STATUSES).not.toContain("published")
    expect(SIMULATED_LABEL).toBe("SIMULATED — NOT ACTUALLY PUBLISHED")
  })
})

describe("mock publishing adapter", () => {
  const spies: ReturnType<typeof vi.spyOn>[] = []
  beforeEach(() => {
    spies.push(
      vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("network used")),
      vi.spyOn(http, "request"),
      vi.spyOn(https, "request"),
      vi.spyOn(net, "connect"),
    )
  })
  afterEach(() => {
    for (const s of spies.splice(0)) s.mockRestore()
  })

  it("returns a synthetic DEMO reference without any network, file or browser access", async () => {
    const channel = channelById("demo-youtube-shorts")!
    const adapter = adapterFor(channel)
    expect(adapter).toBeInstanceOf(MockPublishingAdapter)
    expect(adapter.mode).toBe("mock")
    const result = await adapter.publish({
      publicationId: "00000000-0000-4000-8000-000000000000",
      platform: "youtube_shorts",
      channel,
      manifestSha256: "0".repeat(64),
      files: { video: "/nonexistent/v.mp4", postText: "/x", manifest: "/y" },
    })
    expect(result.kind).toBe("simulated")
    expect(result.label).toBe(SIMULATED_LABEL)
    expect(result.reference).toMatch(SIMULATION_REF)
    expect(result.reference).not.toMatch(/https?:|youtube|youtu\.be/i)
    for (const s of spies) expect(s).not.toHaveBeenCalled()
  })

  it("can be told to fail a demo attempt, still without any network access", async () => {
    const channel = channelById("demo-tiktok")!
    await expect(
      adapterFor(channel).publish(
        {
          publicationId: "00000000-0000-4000-8000-000000000000",
          platform: "tiktok",
          channel,
          manifestSha256: "0".repeat(64),
          files: { video: "", postText: "", manifest: "" },
        },
        { demoFailure: true },
      ),
    ).rejects.toBeInstanceOf(PublishFailure)
    for (const s of spies) expect(s).not.toHaveBeenCalled()
  })

  it("refuses another channel's platform and any non-mock channel", async () => {
    await expect(
      new MockPublishingAdapter("tiktok").publish({
        publicationId: "00000000-0000-4000-8000-000000000000",
        platform: "instagram_reels",
        channel: channelById("demo-instagram-reels")!,
        manifestSha256: "0".repeat(64),
        files: { video: "", postText: "", manifest: "" },
      }),
    ).rejects.toThrow(/own demo channel/)
    expect(() =>
      adapterFor({
        ...channelById("demo-tiktok")!,
        connectionMode: "official" as never,
      }),
    ).toThrow(/aren't implemented/)
  })

  it("contains no network client or social endpoint in Relay's source", async () => {
    const dirs = ["src/server/relay", "src/lib/relay", "src/components/relay"]
    for (const dir of dirs)
      for (const file of await fs.readdir(dir)) {
        const text = await fs.readFile(path.join(dir, file), "utf8")
        expect(text, file).not.toMatch(
          /\bfetch\(\s*["'`]https?:|node:https?["']|node:net["']|child_process|XMLHttpRequest|WebSocket|axios|puppeteer|playwright/,
        )
        expect(text, file).not.toMatch(
          /tiktok\.com|youtube\.com|googleapis\.com|instagram\.com|facebook\.com|graph\.facebook/,
        )
      }
  })
})

describe("post text", () => {
  it("starts from a deterministic, claim-free template with the disclosure", () => {
    const t = postTemplate("  Acme   SteelBoil Kettle ")
    expect(t).toBe(postTemplate("Acme SteelBoil Kettle"))
    expect(t).toBe(
      [
        "Discover the Acme SteelBoil Kettle.",
        "",
        TEMPLATE_DISCLOSURE,
        "",
        "See the product link in the location indicated for this platform.",
      ].join("\n"),
    )
    for (const p of RELAY_PLATFORMS)
      expect(checkPostText(t, p, URL_OK)).toMatchObject({
        ok: true,
        disclosure: "#ad",
      })
  })

  it("requires a clear disclosure and allows only the frozen affiliate URL", () => {
    expect(
      checkPostText("Discover the kettle.", "tiktok", URL_OK),
    ).toMatchObject({ ok: false })
    expect(checkPostText("#adventure time", "tiktok", URL_OK).ok).toBe(false)
    expect(checkPostText("Ad: kettle", "tiktok", URL_OK).ok).toBe(true)
    expect(checkPostText(`#ad Buy here ${URL_OK}`, "tiktok", URL_OK).ok).toBe(
      true,
    )
    expect(checkPostText(`#ad Buy here ${URL_OK}.`, "tiktok", URL_OK).ok).toBe(
      true,
    )
    const wrong = checkPostText("#ad https://evil.example/x", "tiktok", URL_OK)
    expect(wrong).toMatchObject({ ok: false })
    expect(
      checkPostText(
        `#ad ${URL_OK.replace("aff123", "aff999")}`,
        "tiktok",
        URL_OK,
      ).ok,
    ).toBe(false)
  })

  it("enforces platform limits, titles, hashtags and plain text", () => {
    expect(checkPostText(`#ad ${"x".repeat(2200)}`, "tiktok", URL_OK).ok).toBe(
      false,
    )
    expect(
      checkPostText(`#ad ${"x".repeat(2200)}`, "youtube_shorts", URL_OK).ok,
    ).toBe(false)
    expect(
      checkPostText(
        `#ad short title\n${"x".repeat(3000)}`,
        "youtube_shorts",
        URL_OK,
      ).ok,
    ).toBe(true)
    expect(checkPostText("#ad <b>bold</b>", "youtube_shorts", URL_OK).ok).toBe(
      false,
    )
    const tags = Array.from({ length: 30 }, (_, i) => `#t${i}`).join(" ")
    expect(
      checkPostText(tags.replace("#t0", "#ad"), "instagram_reels", URL_OK).ok,
    ).toBe(true)
    expect(checkPostText(`#ad ${tags}`, "instagram_reels", URL_OK).ok).toBe(
      false,
    )
    expect(checkPostText("#ad bell\u0007", "tiktok", URL_OK).ok).toBe(false)
    expect(
      checkPostText("  #ad\r\nline two  ", "tiktok", URL_OK),
    ).toMatchObject({
      ok: true,
      text: "#ad\nline two",
    })
    expect(checkPostText(42, "tiktok", URL_OK).ok).toBe(false)
  })

  it("separates link placement guidance from the link and marks what wasn't verified", () => {
    expect(LINK_PLACEMENT.youtube_shorts.verified).toBe(true)
    expect(LINK_PLACEMENT.tiktok.verified).toBe(false)
    expect(LINK_PLACEMENT.instagram_reels.verified).toBe(false)
    for (const p of RELAY_PLATFORMS)
      expect(LINK_PLACEMENT[p].text).not.toMatch(/https?:/)
  })
})

describe("demo notes", () => {
  it("are optional plain text without links, at most 500 characters", () => {
    expect(checkDemoNotes(undefined)).toEqual({ ok: true, notes: "" })
    expect(
      checkDemoNotes("  Posted to the demo channel.\r\nLooks fine. "),
    ).toEqual({
      ok: true,
      notes: "Posted to the demo channel.\nLooks fine.",
    })
    expect(checkDemoNotes(42).ok).toBe(false)
    expect(checkDemoNotes("x".repeat(501)).ok).toBe(false)
    expect(checkDemoNotes("bell\u0007").ok).toBe(false)
    expect(checkDemoNotes("see https://www.tiktok.com/@me/video/1").ok).toBe(
      false,
    )
  })
})

describe("relay demo mode", () => {
  const db = (database: string, user = "deskverse_test") => ({
    variable: "DATABASE_URL" as const,
    host: "127.0.0.1",
    port: 5432,
    database,
    user,
    password: "x",
  })
  const tmp = path.join(os.tmpdir(), "deskverse-relay-demo-1-abc")
  it("fails closed unless flag, guarded test database and temporary media all hold", () => {
    expect(relayMode({}, db("deskverse_test_x")).demo).toBe(false)
    const on = { DESKVERSE_RELAY_DEMO: "1", DESKVERSE_DATA_DIR: tmp }
    expect(relayMode(on, db("deskverse", "deskverse_app")).demo).toBe(false)
    expect(relayMode(on, db("deskverse_test_x", "deskverse_app")).demo).toBe(
      false,
    )
    expect(relayMode(on, null).demo).toBe(false)
    expect(
      relayMode(
        { ...on, DESKVERSE_DATA_DIR: "/home/someone/.local/share/deskverse" },
        db("deskverse_test_x"),
      ).demo,
    ).toBe(false)
    expect(
      relayMode({ DESKVERSE_RELAY_DEMO: "1" }, db("deskverse_test_x")).demo,
    ).toBe(false)
    expect(
      relayMode({ ...on, DESKVERSE_RELAY_DEMO: "true" }, db("deskverse_test_x"))
        .demo,
    ).toBe(false)
    expect(relayMode(on, db("deskverse_test_relaydemo_1_ab12cd34")).demo).toBe(
      true,
    )
  })
})

describe("package builder", () => {
  let root = ""
  let mp4 = ""
  const bytes = Buffer.from("fake mp4 bytes for the package test")
  const id = "11111111-2222-4333-8444-555555555555"
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "deskverse-relay-unit-"))
    mp4 = path.join(root, "source.mp4")
    await fs.writeFile(mp4, bytes)
  })
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })
  const input = (over: Partial<Parameters<typeof buildPackage>[1]> = {}) => ({
    publicationId: id,
    manifest: { format: "deskverse-relay-package", demo: true },
    mp4Path: mp4,
    mp4Sha256: sha(bytes),
    mp4Bytes: bytes.length,
    postText: "#ad — text",
    ...over,
  })

  it("writes exactly four verified files atomically, private, with a manifest checksum", async () => {
    const built = await buildPackage(root, input())
    const dir = path.join(packagesRoot(root), id)
    expect((await fs.readdir(dir)).sort()).toEqual(
      ["manifest.json", "manifest.sha256", "post.txt", "video.mp4"].sort(),
    )
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o700)
    for (const f of await fs.readdir(dir))
      expect((await fs.stat(path.join(dir, f))).mode & 0o777).toBe(0o600)
    const manifest = await fs.readFile(path.join(dir, "manifest.json"), "utf8")
    expect(built.manifestSha256).toBe(sha(manifest))
    expect(await fs.readFile(path.join(dir, "manifest.sha256"), "utf8")).toBe(
      `${sha(manifest)}  manifest.json\n`,
    )
    expect(JSON.parse(manifest).files).toEqual([
      { name: "video.mp4", bytes: bytes.length, sha256: sha(bytes) },
      {
        name: "post.txt",
        bytes: Buffer.byteLength("#ad — text\n"),
        sha256: sha("#ad — text\n"),
      },
    ])
    expect(await verifyPackage(root, id, built.manifestSha256)).toMatchObject({
      ok: true,
    })
    expect(
      (await fs.readdir(packagesRoot(root))).filter((n) =>
        n.endsWith(".partial"),
      ),
    ).toEqual([])
    await expect(buildPackage(root, input())).rejects.toMatchObject({
      code: "exists",
    })
  })

  it("refuses an MP4 that doesn't match its pinned checksum and leaves nothing behind", async () => {
    await expect(
      buildPackage(root, input({ mp4Sha256: "f".repeat(64) })),
    ).rejects.toMatchObject({ code: "media_mismatch" })
    expect(await fs.readdir(packagesRoot(root))).toEqual([])
  })

  it("replaces a leftover .partial from an interrupted build", async () => {
    await fs.mkdir(path.join(packagesRoot(root), `${id}.partial`), {
      recursive: true,
    })
    await fs.writeFile(
      path.join(packagesRoot(root), `${id}.partial`, "junk"),
      "x",
    )
    const built = await buildPackage(root, input())
    expect(await verifyPackage(root, id, built.manifestSha256)).toMatchObject({
      ok: true,
    })
  })

  it("detects tampering, extra files and symlinks", async () => {
    const built = await buildPackage(root, input())
    const dir = path.join(packagesRoot(root), id)
    await fs.appendFile(path.join(dir, "post.txt"), "edited")
    expect((await verifyPackage(root, id, built.manifestSha256)).ok).toBe(false)
    await fs.writeFile(path.join(dir, "post.txt"), "#ad — text\n")
    expect((await verifyPackage(root, id, built.manifestSha256)).ok).toBe(true)
    await fs.writeFile(path.join(dir, "extra.txt"), "x")
    expect((await verifyPackage(root, id, built.manifestSha256)).ok).toBe(false)
    await fs.rm(path.join(dir, "extra.txt"))
    await fs.rm(path.join(dir, "video.mp4"))
    await fs.symlink(mp4, path.join(dir, "video.mp4"))
    expect((await verifyPackage(root, id, built.manifestSha256)).ok).toBe(false)
    expect((await verifyPackage(root, id, "0".repeat(64))).ok).toBe(false)
  })

  it("serves only the four fixed names inside the package", async () => {
    await buildPackage(root, input())
    expect((await packageFile(root, id, "post.txt")).size).toBe(
      Buffer.byteLength("#ad — text\n"),
    )
    await expect(packageFile(root, id, "../source.mp4")).rejects.toBeInstanceOf(
      PackageError,
    )
    await expect(packageFile(root, id, "secret.txt")).rejects.toBeInstanceOf(
      PackageError,
    )
    await expect(
      packageFile(root, "../../etc", "post.txt"),
    ).rejects.toBeInstanceOf(PackageError)
  })
})
