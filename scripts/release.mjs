// @ts-check
/**
 * Bump the version and publish to npm.
 *
 * @purpose One command replaces the manual "edit version, test, typecheck,
 * publish, tag, push" sequence, so a release cannot skip a gate or forget the
 * tag.
 * @rationale The gates live in `prepublishOnly`, which npm runs on every publish
 * path, so the GitHub Actions workflow is gated by the same commands instead of
 * a duplicated list.
 *   (1) Order matters: version is bumped only after the checks pass, so a
 *       failing suite never leaves a bumped package.json behind.
 *   (2) `npm version` refuses to run outside a git repo with tags, so the
 *       no-git case falls back to `--no-git-tag-version`.
 * @invariants Never publishes a dirty tree; never publishes without
 * `npm test` + `npm run typecheck` passing (enforced by prepublishOnly).
 */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

const BUMP_KINDS = new Set(["patch", "minor", "major"])
const args = process.argv.slice(2)
const dryRun = args.includes("--dry-run")
const bump = args.find((a) => !a.startsWith("--"))

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

function run(command, commandArgs) {
  return execFileSync(command, commandArgs, { stdio: "inherit", cwd: new URL("..", import.meta.url) })
}

function probe(command, commandArgs) {
  try {
    execFileSync(command, commandArgs, { stdio: "pipe", cwd: new URL("..", import.meta.url) })
    return true
  } catch {
    return false
  }
}

if (!bump || !BUMP_KINDS.has(bump)) {
  process.stderr.write(`usage: npm run release -- <patch|minor|major> [--dry-run]\n`)
  process.exit(1)
}

// `private: true` makes npm publish a no-op with a warning, which reads like
// success. Fail loudly instead.
if (pkg.private === true) {
  process.stderr.write(`package.json still has "private": true — remove it to publish.\n`)
  process.exit(1)
}

const isGit = probe("git", ["rev-parse", "--is-inside-work-tree"])

if (isGit) {
  // `git diff` alone misses untracked files, and an untracked file is exactly
  // what a forgotten new test or script looks like just before a release.
  const dirty = execFileSync("git", ["status", "--porcelain"], {
    cwd: new URL("..", import.meta.url),
    encoding: "utf8",
  }).trim()
  if (dirty) {
    process.stderr.write(`working tree is dirty — commit or stash before releasing:\n${dirty}\n`)
    process.exit(1)
  }
  if (!probe("git", ["symbolic-ref", "--quiet", "HEAD"])) {
    process.stderr.write("HEAD is detached — check out a branch before releasing.\n")
    process.exit(1)
  }
  run("git", ["fetch", "--tags", "--quiet"])
}

// Gates first: prepublishOnly repeats them, but failing here keeps the working
// tree clean on a red suite.
run("npm", ["test"])
run("npm", ["run", "typecheck"])

const versionArgs = isGit
  ? ["version", bump, "-m", "chore(release): v%s"]
  : ["version", bump, "--no-git-tag-version"]

if (dryRun) {
  process.stdout.write(`[release] dry run — would run: npm ${versionArgs.join(" ")}\n`)
} else {
  run("npm", versionArgs)
}

const nextVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version
// --ignore-scripts skips `prepublishOnly`, which already ran above. Running the
// suite twice per release buys nothing and doubles the wait.
const publishArgs = ["publish", "--ignore-scripts"]
if (dryRun) publishArgs.push("--dry-run")

try {
  run("npm", publishArgs)
} catch (err) {
  process.stderr.write(`[release] publish failed for v${nextVersion}. The version bump is already applied.\n`)
  throw err
}

if (isGit && !dryRun) {
  run("git", ["push", "--follow-tags"])
}

process.stdout.write(
  `[release] ${dryRun ? "dry run ok, would publish" : "published"} opencode-agy-acp@${nextVersion}\n`,
)
