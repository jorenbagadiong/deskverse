import "server-only"

import { createHash } from "node:crypto"
import { constants, promises as fs } from "node:fs"
import path from "node:path"

import { isUuid } from "@/lib/tickets/validation"
import {
  PACKAGE_FILES,
  isPackageFile,
  type PackageFile,
} from "@/lib/relay/types"
import { canonicalJson, sha256 } from "@/server/orchestrator/canonical"
import { fileDigest } from "@/server/vera/video"
import { resolveInside } from "@/server/video/storage"

/**
 * Relay export packages (DV-007B1), stored under
 * `<data folder>/relay/packages/<publication id>/`:
 *
 *   video.mp4         a byte copy of the exact approved Pixel MP4
 *   post.txt          the owner-reviewed post text version
 *   manifest.json     pins, affiliate destination and every file's SHA-256
 *   manifest.sha256   checksum of manifest.json ("<hex>  manifest.json")
 *
 * A package is written to `<id>.partial`, verified, then renamed, so a
 * finished package is always complete. Paths are built from validated ids
 * and fixed names only; symlinks are refused everywhere.
 */

const DIR_MODE = 0o700
const FILE_MODE = 0o600

export class PackageError extends Error {
  constructor(
    readonly code: "media_mismatch" | "package_mismatch" | "exists" | "unsafe",
    message: string,
  ) {
    super(message)
    this.name = "PackageError"
  }
}

export interface PackageFileEntry {
  name: PackageFile
  bytes: number
  sha256: string
}

export function packagesRoot(dataRoot: string) {
  return path.join(path.resolve(dataRoot), "relay", "packages")
}

function packageDir(dataRoot: string, id: string, partial = false) {
  if (!isUuid(id)) throw new PackageError("unsafe", "Invalid package id.")
  return resolveInside(packagesRoot(dataRoot), partial ? `${id}.partial` : id)
}

/** Creates relay/packages (mode 700) and refuses symlinked folders. */
async function ensureRoot(dataRoot: string) {
  const root = packagesRoot(dataRoot)
  await fs.mkdir(root, { recursive: true, mode: DIR_MODE })
  for (const dir of [path.dirname(root), root]) {
    const stat = await fs.lstat(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new PackageError(
        "unsafe",
        "The Relay package folder isn't a private directory.",
      )
  }
  return root
}

async function regularFile(file: string) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.isSymbolicLink())
    throw new PackageError(
      "package_mismatch",
      "A package file isn't a regular file.",
    )
  return stat
}

export interface BuildPackageInput {
  publicationId: string
  /** Everything the manifest pins (files are added here). */
  manifest: Record<string, unknown>
  mp4Path: string
  mp4Sha256: string
  mp4Bytes: number
  postText: string
}

export interface BuiltPackage {
  manifestSha256: string
  bytes: number
  files: PackageFileEntry[]
}

export async function buildPackage(
  dataRoot: string,
  input: BuildPackageInput,
): Promise<BuiltPackage> {
  return assemble(dataRoot, input, null)
}

/**
 * Rebuilds a package whose files are missing or damaged (DV-007B3). The
 * result replaces the package folder only if the rebuilt manifest's SHA-256
 * equals `expectedManifestSha256` (the checksum recorded when the package
 * was prepared): byte-identical or nothing. Otherwise the partial build is
 * discarded and whatever is on disk is left exactly as it was.
 */
export function rebuildPackage(
  dataRoot: string,
  input: BuildPackageInput,
  expectedManifestSha256: string,
): Promise<BuiltPackage> {
  return assemble(dataRoot, input, expectedManifestSha256)
}

async function assemble(
  dataRoot: string,
  input: BuildPackageInput,
  /** Set when rebuilding: the checksum the result must reproduce. */
  expectedManifestSha256: string | null,
): Promise<BuiltPackage> {
  await ensureRoot(dataRoot)
  const final = packageDir(dataRoot, input.publicationId)
  const partial = packageDir(dataRoot, input.publicationId, true)
  if (
    expectedManifestSha256 === null &&
    (await fs.lstat(final).catch(() => null))
  )
    throw new PackageError("exists", "This package already exists.")
  // A leftover from an interrupted build is never used: start again.
  await fs.rm(partial, { recursive: true, force: true })
  await fs.mkdir(partial, { mode: DIR_MODE })
  try {
    const video = resolveInside(partial, "video.mp4")
    await fs.copyFile(input.mp4Path, video, constants.COPYFILE_EXCL)
    await fs.chmod(video, FILE_MODE)
    const videoStat = await regularFile(video)
    const videoSha = await fileDigest(video)
    if (videoSha !== input.mp4Sha256 || videoStat.size !== input.mp4Bytes)
      throw new PackageError(
        "media_mismatch",
        "The approved MP4 doesn't match its recorded checksum. Nothing was prepared.",
      )
    const postBytes = Buffer.from(`${input.postText}\n`, "utf8")
    await fs.writeFile(resolveInside(partial, "post.txt"), postBytes, {
      mode: FILE_MODE,
      flag: "wx",
    })
    const files: PackageFileEntry[] = [
      { name: "video.mp4", bytes: videoStat.size, sha256: videoSha },
      {
        name: "post.txt",
        bytes: postBytes.length,
        sha256: createHash("sha256").update(postBytes).digest("hex"),
      },
    ]
    const manifestText = `${JSON.stringify({ ...input.manifest, files }, null, 2)}\n`
    const manifestSha256 = sha256(manifestText)
    if (
      expectedManifestSha256 !== null &&
      manifestSha256 !== expectedManifestSha256
    )
      throw new PackageError(
        "package_mismatch",
        "The rebuilt package differs from the one that was prepared (its manifest checksum doesn't match), so nothing was restored.",
      )
    await fs.writeFile(resolveInside(partial, "manifest.json"), manifestText, {
      mode: FILE_MODE,
      flag: "wx",
    })
    await fs.writeFile(
      resolveInside(partial, "manifest.sha256"),
      `${manifestSha256}  manifest.json\n`,
      { mode: FILE_MODE, flag: "wx" },
    )
    const check = await verifyPackageDir(partial, manifestSha256)
    if (!check.ok)
      throw new PackageError("package_mismatch", check.problems.join(" "))
    // Rebuilding replaces whatever broken folder is there (derived data).
    if (expectedManifestSha256 !== null)
      await fs.rm(final, { recursive: true, force: true })
    await fs.rename(partial, final)
    return {
      manifestSha256,
      bytes: check.bytes,
      files,
    }
  } catch (error) {
    await fs.rm(partial, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

/** Removes a finished package (only used when its database record failed to commit). */
export async function discardPackage(dataRoot: string, id: string) {
  await fs.rm(packageDir(dataRoot, id), { recursive: true, force: true })
}

export type PackageCheck =
  | { ok: true; bytes: number; manifest: Record<string, unknown> }
  | { ok: false; problems: string[] }

async function verifyPackageDir(
  dir: string,
  expectedManifestSha256: string,
): Promise<PackageCheck> {
  const problems: string[] = []
  try {
    const stat = await fs.lstat(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink())
      return { ok: false, problems: ["The package folder is missing."] }
    const names = (await fs.readdir(dir)).sort()
    if (canonicalJson(names) !== canonicalJson([...PACKAGE_FILES].sort()))
      problems.push("The package doesn't contain exactly its four files.")
    const manifestPath = resolveInside(dir, "manifest.json")
    await regularFile(manifestPath)
    const manifestText = await fs.readFile(manifestPath, "utf8")
    const manifestSha = sha256(manifestText)
    if (manifestSha !== expectedManifestSha256)
      problems.push("manifest.json differs from the recorded package checksum.")
    const sumPath = resolveInside(dir, "manifest.sha256")
    await regularFile(sumPath)
    if (
      (await fs.readFile(sumPath, "utf8")) !== `${manifestSha}  manifest.json\n`
    )
      problems.push("manifest.sha256 doesn't match manifest.json.")
    const manifest = JSON.parse(manifestText) as {
      files?: PackageFileEntry[]
    } & Record<string, unknown>
    let bytes = Buffer.byteLength(manifestText)
    for (const entry of manifest.files ?? []) {
      if (!isPackageFile(entry.name)) {
        problems.push("The manifest lists an unknown file.")
        continue
      }
      const file = resolveInside(dir, entry.name)
      const fstat = await regularFile(file)
      if (
        fstat.size !== entry.bytes ||
        (await fileDigest(file)) !== entry.sha256
      )
        problems.push(`${entry.name} doesn't match its manifest checksum.`)
      bytes += fstat.size
    }
    if ((manifest.files ?? []).length !== 2)
      problems.push("The manifest must list video.mp4 and post.txt.")
    return problems.length
      ? { ok: false, problems }
      : { ok: true, bytes, manifest }
  } catch (error) {
    if (error instanceof PackageError)
      return { ok: false, problems: [error.message] }
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT")
      return { ok: false, problems: ["A package file is missing."] }
    if (error instanceof SyntaxError)
      return { ok: false, problems: ["manifest.json isn't valid JSON."] }
    throw error
  }
}

/** Verifies a finished package against the checksum recorded in PostgreSQL. */
export function verifyPackage(
  dataRoot: string,
  id: string,
  expectedManifestSha256: string,
) {
  return verifyPackageDir(packageDir(dataRoot, id), expectedManifestSha256)
}

export type PackageState = "intact" | "missing" | "damaged"

/**
 * Whether a package's files are all there and match the recorded checksum
 * ("intact"), absent ("missing", e.g. after restoring a backup: package
 * files aren't backed up) or present but wrong ("damaged").
 */
export async function packageState(
  dataRoot: string,
  id: string,
  expectedManifestSha256: string,
): Promise<{ state: PackageState; problems: string[] }> {
  const dir = packageDir(dataRoot, id)
  const stat = await fs.lstat(dir).catch(() => null)
  if (!stat)
    return { state: "missing", problems: ["The package folder is missing."] }
  return stateOfCheck(await verifyPackageDir(dir, expectedManifestSha256))
}

/** Classifies an existing verification result (see packageState). */
export function stateOfCheck(check: PackageCheck): {
  state: PackageState
  problems: string[]
} {
  if (check.ok) return { state: "intact", problems: [] }
  return {
    state: check.problems.some((p) => /missing/i.test(p))
      ? "missing"
      : "damaged",
    problems: check.problems,
  }
}

/** Whether a package folder exists at all (a cheap, read-only probe). */
export async function packageFolderExists(dataRoot: string, id: string) {
  const stat = await fs
    .lstat(path.join(packageDir(dataRoot, id), "manifest.json"))
    .catch(() => null)
  return !!stat && stat.isFile()
}

/** A package file for download; only the four fixed names, never a symlink. */
export async function packageFile(dataRoot: string, id: string, name: string) {
  if (!isPackageFile(name))
    throw new PackageError("unsafe", "Unknown package file.")
  const file = resolveInside(packageDir(dataRoot, id), name)
  const stat = await regularFile(file)
  return { path: file, size: stat.size }
}
