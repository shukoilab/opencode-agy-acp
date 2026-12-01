import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const ROOT = resolve(import.meta.dirname, "..")
const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"))

test("S1: the package is publishable and ships only runtime files", () => {
  assert.notEqual(pkg.private, true, '"private": true makes npm publish a silent no-op')
  assert.ok(pkg.files.includes("src"), "src must ship")
  assert.ok(!pkg.files.includes("test"), "tests must not ship")
  assert.ok(pkg.exports["."], "the server part must be exported")
  assert.ok(pkg.exports["./tui"], "the TUI part must be exported")
})

test("S2: the published entrypoints exist on disk", () => {
  const exports: Record<string, string> = pkg.exports
  for (const target of Object.values(exports)) {
    assert.doesNotThrow(() => readFileSync(resolve(ROOT, target)), `${target} must exist`)
  }
})

test("S3: publishing is gated by the same commands as the local gatekeeper", () => {
  assert.equal(pkg.scripts.prepublishOnly, "npm test && npm run typecheck")
})

test("S4: the release script refuses a missing or unknown bump kind", () => {
  for (const args of [[], ["tiny"]]) {
    const result = spawnSync(process.execPath, [resolve(ROOT, "scripts", "release.mjs"), ...args], {
      encoding: "utf8",
    })
    assert.equal(result.status, 1, `release.mjs ${args.join(" ")} must exit 1`)
    assert.match(result.stderr, /usage: npm run release/)
  }
})
