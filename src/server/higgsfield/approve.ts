import { promises as fs } from "node:fs"
import path from "node:path"

import type pg from "pg"

import {
  FINISH_PLATFORMS,
  finishPostProblems,
  POSTING_STEPS,
  type FinishPlatform,
} from "@/lib/higgsfield/finish"
import { normalizePostText } from "@/lib/relay/text"
import {
  fileSha256,
  finishDir,
  FinishError,
  type FinishRecord,
} from "@/server/higgsfield/finish"
import { readReview } from "@/server/higgsfield/review"

/**
 * The owner's final approval and Relay's posting packages (Higgsfield
 * workflow, steps 7–8). Approving needs Vera's passed review and valid
 * post text for each platform; it writes one folder per platform:
 *
 *   packages/<tiktok|shopee_video>/video.mp4   copy of the finished MP4
 *   packages/<…>/post.txt                      the approved caption
 *   packages/<…>/manifest.json                 pins and SHA-256 of each file
 *
 * Nothing is posted: the owner uploads each package in the app (no
 * account access here, see POSTING_STEPS). Approving again rebuilds them.
 */

export interface PackageView {
  platform: FinishPlatform
  files: {
    name: "video.mp4" | "post.txt" | "manifest.json"
    bytes: number
    sha256: string
  }[]
  steps: string[]
}

export interface Approval {
  finishId: string
  approvedAt: string
  affiliateUrl: string
  posts: Record<FinishPlatform, string>
  packages: PackageView[]
}

const FILE_MODE = 0o600

export async function affiliateUrlFor(pool: pg.Pool, record: FinishRecord) {
  return (
    (
      await pool.query<{ affiliate_url: string }>(
        "SELECT affiliate_url FROM ticket_products WHERE id = $1 AND ticket_id = $2",
        [record.productId, record.ticketId],
      )
    ).rows[0]?.affiliate_url ?? ""
  )
}

export async function approveFinish(
  pool: pg.Pool,
  dataRoot: string,
  record: FinishRecord,
  rawPosts: Record<string, unknown>,
  now = new Date(),
): Promise<Approval> {
  const review = await readReview(dataRoot, record)
  if (!review?.passed)
    throw new FinishError("Vera hasn't passed this video yet.")
  const affiliateUrl = await affiliateUrlFor(pool, record)
  const posts = {} as Record<FinishPlatform, string>
  const problems: string[] = []
  for (const p of FINISH_PLATFORMS) {
    const text = typeof rawPosts[p] === "string" ? (rawPosts[p] as string) : ""
    problems.push(...finishPostProblems(p, text, affiliateUrl))
    posts[p] = normalizePostText(text)
  }
  if (problems.length) throw new FinishError(problems.join(" "))

  const dir = finishDir(dataRoot, record.scriptId, record.id)
  const video = path.join(dir, "video.mp4")
  if ((await fileSha256(video).catch(() => null)) !== record.output.sha256)
    throw new FinishError("The finished MP4 changed on disk. Finish it again.")
  const root = path.join(dir, "packages")
  const partial = path.join(dir, "packages.partial")
  await fs.rm(partial, { recursive: true, force: true })
  const packages: PackageView[] = []
  for (const platform of FINISH_PLATFORMS) {
    const folder = path.join(partial, platform)
    await fs.mkdir(folder, { recursive: true, mode: 0o700 })
    await fs.copyFile(video, path.join(folder, "video.mp4"))
    await fs.writeFile(path.join(folder, "post.txt"), `${posts[platform]}\n`, {
      mode: FILE_MODE,
    })
    const files: PackageView["files"] = []
    for (const name of ["video.mp4", "post.txt"] as const) {
      const f = path.join(folder, name)
      files.push({
        name,
        bytes: (await fs.stat(f)).size,
        sha256: await fileSha256(f),
      })
    }
    if (files[0].sha256 !== record.output.sha256)
      throw new FinishError("Copying the video failed. Try again.")
    const manifest = {
      format: "higgsfield-package/1",
      platform,
      finishId: record.id,
      scriptId: record.scriptId,
      ticketId: record.ticketId,
      productId: record.productId,
      productName: record.productName,
      affiliateUrl,
      aiGenerated: true,
      approvedAt: now.toISOString(),
      files,
      steps: POSTING_STEPS[platform],
    }
    const mf = path.join(folder, "manifest.json")
    await fs.writeFile(mf, JSON.stringify(manifest, null, 2), {
      mode: FILE_MODE,
    })
    files.push({
      name: "manifest.json",
      bytes: (await fs.stat(mf)).size,
      sha256: await fileSha256(mf),
    })
    packages.push({ platform, files, steps: POSTING_STEPS[platform] })
  }
  await fs.rm(root, { recursive: true, force: true })
  await fs.rename(partial, root)
  const approval: Approval = {
    finishId: record.id,
    approvedAt: now.toISOString(),
    affiliateUrl,
    posts,
    packages,
  }
  await fs.writeFile(
    path.join(dir, "approval.json"),
    JSON.stringify(approval, null, 2),
    { mode: FILE_MODE },
  )
  return approval
}

export async function readApproval(
  dataRoot: string,
  record: FinishRecord,
): Promise<Approval | null> {
  try {
    const a = JSON.parse(
      await fs.readFile(
        path.join(
          finishDir(dataRoot, record.scriptId, record.id),
          "approval.json",
        ),
        "utf8",
      ),
    ) as Approval
    return a.finishId === record.id ? a : null
  } catch {
    return null
  }
}
