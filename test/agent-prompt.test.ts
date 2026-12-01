import assert from "node:assert/strict"
import { test } from "node:test"
import { composeAgentPrompt, isReadOnlyAgent } from "../src/config.ts"

// Permission arrays captured from a live `GET /api/agent` on OpenCode v2.4.3.
const PLAN_RULES = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "edit", resource: "*", effect: "deny" },
  { action: "question", resource: "*", effect: "allow" },
]
const BUILD_RULES = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "question", resource: "*", effect: "allow" },
]

test("S10: the built-in plan agent is read-only", () => {
  assert.equal(isReadOnlyAgent(PLAN_RULES), true)
})

test("S10: the built-in build agent is writable", () => {
  assert.equal(isReadOnlyAgent(BUILD_RULES), false)
})

test("S10: a later allow rule re-enables editing", () => {
  assert.equal(
    isReadOnlyAgent([
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: "*", effect: "allow" },
    ]),
    false,
  )
})

test("S10: an edit deny scoped to a single file is not a read-only agent", () => {
  assert.equal(isReadOnlyAgent([{ action: "edit", resource: "src/*.ts", effect: "deny" }]), false)
})

test("S10: an unrelated deny rule does not mark the agent read-only", () => {
  assert.equal(isReadOnlyAgent([{ action: "bash", resource: "*", effect: "deny" }]), false)
})

test("S10: a delegation lock is not a read-only agent", () => {
  // "*: deny" + "agy: allow" locks the agent to one tool. It must not be read as
  // read-only, or the turn would silently run in plan mode.
  assert.equal(
    isReadOnlyAgent([
      { action: "*", resource: "*", effect: "deny" },
      { action: "agy", resource: "*", effect: "allow" },
    ]),
    false,
  )
})

test("S10: a wildcard deny with an edit allow is writable", () => {
  assert.equal(
    isReadOnlyAgent([
      { action: "*", resource: "*", effect: "deny" },
      { action: "agy", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "allow" },
    ]),
    false,
  )
})

test("S10: the built-in Plan shape stays read-only", () => {
  // Captured live: "*: allow", "edit: *: deny", allow for the plan directory.
  assert.equal(
    isReadOnlyAgent([
      { action: "*", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: "/home/user/.opencode/plan/*", effect: "allow" },
    ]),
    true,
  )
})

test("S10: missing or empty rules mean writable", () => {
  assert.equal(isReadOnlyAgent(undefined), false)
  assert.equal(isReadOnlyAgent([]), false)
})

test("S11: system and string instructions are concatenated in order", () => {
  assert.equal(composeAgentPrompt("BASE", "EXTRA"), "BASE\n\nEXTRA")
})

test("S11: only the selected half of an instruction pair is forwarded", () => {
  assert.equal(
    composeAgentPrompt(undefined, { selected: "ON", unselected: "OFF" }),
    "ON",
  )
})

test("S11: whitespace-only and missing values collapse to an empty prompt", () => {
  assert.equal(composeAgentPrompt("   ", undefined), "")
  assert.equal(composeAgentPrompt(undefined, undefined), "")
  assert.equal(composeAgentPrompt(undefined, { selected: "  " }), "")
})

test("S11: surrounding whitespace is trimmed from each part", () => {
  assert.equal(composeAgentPrompt("  A  ", "  B  "), "A\n\nB")
})
