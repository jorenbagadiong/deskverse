import "../load-env"

import { readDatabaseConfig } from "@/server/db/config"
import { createPool } from "@/server/db/pool"
import {
  campaignTestingAllowed,
  readOrchestratorConfig,
  verificationAllowed,
} from "@/server/orchestrator/config"
import {
  CAMPAIGN_READY,
  createRegistry,
  PRODUCTION_WORKFLOW,
} from "@/server/orchestrator/workflows"
import { createRunner } from "@/server/process/run-executable"
import { Worker } from "@/server/orchestrator/worker"
import { readScoutConfig, testNetworkAllowed } from "@/server/scout/config"
import { quillTestHooks, readQuillConfig } from "@/server/quill/ollama"
import { createQuillHandler } from "@/server/quill/handler"
import { createVeraHandler } from "@/server/vera/handler"
import { createPixelHandler } from "@/server/pixel/handler"
import {
  getFfmpegCapabilities,
  resolveExecutable,
} from "@/server/video/ffmpeg-capabilities"
import { fontDirectory, loadVideoFont } from "@/server/video/font-metrics"
import { RenderGate } from "@/server/video/render-gate"
import { renderThreads } from "@/server/video/render-queue"
import { resolveDataRoot } from "@/server/video/storage"
import { createScoutHandler } from "@/server/scout/handler"
import { createDatabase } from "@/server/db/pool"
import { advanceApprovedPicks } from "@/server/scout/picks-pipeline"
import { parseTestNetwork, testNetwork } from "@/server/scout/net/test-network"

/**
 * yarn worker:start — the dedicated local orchestrator worker (DV-004C).
 *
 * A separate process from Next.js. Loads .env.local like `next dev`,
 * connects with DATABASE_URL, claims tasks it has handlers for, and stops
 * safely on Ctrl-C / SIGTERM (running tasks finish or are handed back).
 * A second signal exits immediately (leases then expire and are recovered).
 *
 * Production handlers (DV-005A): Scout's `scout.research`, registered when
 * source retrieval is switched on (DESKVERSE_SCOUT_RETRIEVAL=on). Without
 * it the worker only recovers expired leases and waits. Deterministic
 * verification handlers load only with DESKVERSE_ORCHESTRATOR_VERIFICATION=1
 * on a test database; so does Scout's fixture network
 * (DESKVERSE_SCOUT_TEST_NETWORK).
 */
const db = readDatabaseConfig()
if (!db.ok) {
  console.error(`✗ ${db.message}`)
  process.exit(1)
}
const database = db.config
const config = readOrchestratorConfig()
const verification = verificationAllowed(process.env, database)
if (process.env.DESKVERSE_ORCHESTRATOR_VERIFICATION === "1" && !verification) {
  console.error(
    "✗ Verification handlers only run on a test database (deskverse_test_*). Refusing to start.",
  )
  process.exit(1)
}
if (
  process.env.DESKVERSE_SCOUT_TEST_NETWORK &&
  !testNetworkAllowed(process.env, database)
) {
  console.error(
    "✗ Scout's fixture network only runs on a test database (deskverse_test_*). Refusing to start.",
  )
  process.exit(1)
}
const scout = readScoutConfig()
const quill = readQuillConfig()
let quillTest: ReturnType<typeof quillTestHooks> = null
try {
  quillTest = quillTestHooks(process.env, database)
} catch {
  console.error(
    "✗ DESKVERSE_QUILL_TEST only runs on a test database (deskverse_test_*). Refusing to start.",
  )
  process.exit(1)
}
const fixture = process.env.DESKVERSE_SCOUT_TEST_NETWORK
  ? parseTestNetwork(process.env.DESKVERSE_SCOUT_TEST_NETWORK)
  : null
const pool = createPool(database, {
  max: config.slots + 3,
  applicationName: "deskverse-worker",
})
// Pixel (DV-005C): the same data folder, render gate and FFmpeg as Pixel Studio.
const dataRoot = resolveDataRoot()
const ffmpeg = resolveExecutable("ffmpeg", process.env.DESKVERSE_FFMPEG_PATH)
const ffprobe = resolveExecutable("ffprobe", process.env.DESKVERSE_FFPROBE_PATH)
let pixelTest:
  | {
      crashAt: "during-render" | "after-output" | "before-commit"
      product: string
    }[]
  | null = null
if (process.env.DESKVERSE_PIXEL_TEST) {
  if (
    !/^deskverse_test(_[a-z0-9_]{1,40})?$/.test(database.database) ||
    !database.user.includes("test")
  ) {
    console.error(
      "✗ DESKVERSE_PIXEL_TEST only runs on a test database (deskverse_test_*). Refusing to start.",
    )
    process.exit(1)
  }
  pixelTest = JSON.parse(process.env.DESKVERSE_PIXEL_TEST)
}
const pixel =
  ffmpeg.ok && ffprobe.ok
    ? createPixelHandler({
        pool,
        dataRoot,
        gate: new RenderGate(dataRoot, { log: (l) => console.log(l) }),
        commands: { ffmpeg: ffmpeg.command, ffprobe: ffprobe.command },
        getCapabilities: () => getFfmpegCapabilities(),
        fonts: { bold: loadVideoFont("bold"), medium: loadVideoFont("medium") },
        fontDir: fontDirectory(),
        threads: renderThreads(),
        log: (l) => console.log(l),
        test: pixelTest,
      })
    : null
const registry = createRegistry({
  verification,
  production: [
    // Quill (DV-005B) reads only the database, so it is always available.
    createQuillHandler({ pool, config: quill, test: quillTest }),
    // Pixel (DV-005C) needs FFmpeg and FFprobe.
    ...(pixel ? [pixel] : []),
    ...(ffmpeg.ok && ffprobe.ok
      ? [
          createVeraHandler({
            pool,
            dataRoot,
            commands: { ffmpeg: ffmpeg.command, ffprobe: ffprobe.command },
          }),
        ]
      : []),
    ...(scout.retrieval
      ? [
          createScoutHandler({
            config: scout,
            ...(fixture
              ? {
                  network: testNetwork(fixture),
                  crashBeforeCommit: (name, attempt) =>
                    Boolean(fixture.crashBeforeCommit) &&
                    name.includes(fixture.crashBeforeCommit!) &&
                    attempt === 1,
                }
              : {}),
          }),
        ]
      : []),
  ],
})
async function start() {
  const campaignCapable = Boolean(
    (CAMPAIGN_READY || campaignTestingAllowed(process.env, database)) &&
    PRODUCTION_WORKFLOW.stages.every(({ stage }) => registry.has(stage)) &&
    process.platform === "linux" &&
    (await createRunner()("flock", ["--version"])).ok &&
    (await getFfmpegCapabilities()).status === "ready",
  )
  // Approved top picks move on by themselves: Ready → Scout → Quill.
  const drizzle = createDatabase(pool)
  const worker = new Worker({
    pool,
    registry,
    campaignCapable,
    ...config,
    onTick: async () => {
      await advanceApprovedPicks(drizzle, pool, dataRoot, {
        researchAvailable: scout.retrieval,
      })
    },
  }).start()

  console.log(
    `[worker] ${worker.id} started (pid ${process.pid}) on ${database.database}`,
  )
  const stages = [...registry.values()]
  console.log(
    stages.length > 0
      ? `[worker] handlers: ${stages.map((h) => `${h.stage} (${h.kind === "verification" ? "verification only, no real work" : "production"})`).join(", ")}`
      : "[worker] no handlers enabled; recovering leases and waiting",
  )
  if (registry.get("scout.research"))
    console.log(
      `[worker] Scout research: reads owner-supplied reference pages${fixture ? " (FIXTURE NETWORK: test sites only)" : ""}; extraction ${scout.extraction}${scout.extraction === "ollama" && !scout.ollama ? ` (unusable: ${scout.ollamaProblem})` : ""}`,
    )
  else
    console.log(
      "[worker] Scout research is off (set DESKVERSE_SCOUT_RETRIEVAL=on in .env.local to enable it)",
    )
  console.log(
    `[worker] Quill scriptwriting: ${quill.generation === "ollama" ? (quill.ollama ? `template + local model ${quill.ollama.model}` : `template only (local model unusable: ${quill.ollamaProblem})`) : "template mode (no AI model)"}`,
  )
  console.log(
    pixel
      ? `[worker] Pixel ticket videos: on (render gate ${dataRoot}/locks/render.lock, shared with Pixel Studio)`
      : "[worker] Pixel ticket videos: off (FFmpeg/FFprobe not found; see DESKVERSE_FFMPEG_PATH)",
  )
  console.log(
    campaignCapable
      ? "[worker] automatic campaign handoffs available"
      : "[worker] automatic campaign handoffs unavailable (release gate or required capabilities)",
  )

  let stopping = false
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      if (stopping) {
        console.log(
          "[worker] second signal: exiting now; unfinished leases will expire and be recovered",
        )
        process.exit(130)
      }
      stopping = true
      console.log(
        `[worker] ${signal}: finishing running tasks (up to ${config.shutdownGraceMs} ms), claiming nothing new`,
      )
      void worker
        .stop()
        .then(() => pool.end())
        .then(() => {
          console.log("[worker] stopped cleanly")
          process.exit(0)
        })
    })
}

void start().catch(async () => {
  console.error(
    "✗ The worker could not start. Check the local database and tool configuration.",
  )
  await pool.end()
  process.exitCode = 1
})
