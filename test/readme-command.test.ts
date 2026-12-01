import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

// The README ships a copy of the slash command so users can paste it as-is.
// A stale copy teaches the wrong call shape, so pin it to the documented rules.
const README = readFileSync(resolve(import.meta.dirname, "..", "README.md"), "utf8")

function commandTemplate(): string {
  const block = README.match(/```jsonc\n\{\n  "commands": \{[\s\S]*?```/)
  assert.ok(block, "README must document the slash command in a jsonc block")
  const parsed = JSON.parse(block![0].replace(/^```jsonc\n/, "").replace(/```$/, ""))
  return parsed.commands.agy.template
}

test("S1: the documented slash command calls the tool exactly once", () => {
  const template = commandTemplate()
  assert.match(template, /calling it \*\*exactly once\*\*/)
  assert.match(template, /setting `prompt` to the full task text/)
})

test("S2: the documented slash command never passes agent", () => {
  const block = README.match(/```jsonc\n\{\n  "commands": \{[\s\S]*?```/)!
  assert.doesNotMatch(block[0], /"agent"\s*:/)
  assert.match(commandTemplate(), /Do not pass `agent`/)
})

test("S3: the documented slash command warns that agy cannot see the conversation", () => {
  const template = commandTemplate()
  assert.match(template, /agy cannot see this conversation/)
  assert.match(template, /\$ARGUMENTS/)
})
