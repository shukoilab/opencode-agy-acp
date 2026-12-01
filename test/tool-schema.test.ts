import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

// A tool schema without a real description makes models guess the arguments.
// This guard fails if a parameter loses its explanation or drifts too thin.
const SOURCE = readFileSync(resolve(import.meta.dirname, "..", "src", "index.ts"), "utf8")
const PARAMS = ["prompt", "agent", "model", "thought_level", "mode", "image_paths", "new_session"]

test("S1: every agy tool parameter is described for an unfamiliar model", () => {
  for (const name of PARAMS) {
    const start = SOURCE.indexOf(`            ${name}: {`)
    assert.ok(start >= 0, `${name} must exist in the tool schema`)
    const block = SOURCE.slice(start, SOURCE.indexOf("\n            },", start))
    const description = block.slice(block.indexOf("description:")).replace(/[",+\n\s]/g, "")
    assert.ok(description.length >= 40, `${name} description is too thin (${description.length} chars)`)
  }
})

test("S2: the tool description tells the model what agy cannot see", () => {
  assert.match(SOURCE, /no knowledge of this conversation/)
  assert.match(SOURCE, /Call it once per task/)
})
