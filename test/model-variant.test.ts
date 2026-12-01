import { test } from "node:test"
import assert from "node:assert/strict"
import { splitModelVariant } from "../src/config.ts"

test("S1: a suffixed model id is split into base model and thought level", () => {
  assert.deepEqual(splitModelVariant("gemini-4-hydrogen-low", ["low", "medium", "high", "xhigh"]), {
    model: "gemini-4-hydrogen",
    thoughtLevel: "low",
  })
})

test("S2: a model id without a supported suffix is kept whole", () => {
  assert.deepEqual(splitModelVariant("gemini-4-hydrogen", ["low", "medium", "high", "xhigh"]), {
    model: "gemini-4-hydrogen",
  })
})

test("S3: a dash-containing model whose tail is not a level is kept whole", () => {
  assert.deepEqual(splitModelVariant("claude-sonnet-4-6", ["low", "medium", "high"]), {
    model: "claude-sonnet-4-6",
  })
})

test("S4: a provider-prefixed id splits on the last supported suffix", () => {
  assert.deepEqual(splitModelVariant("provider/gemini-4-hydrogen-xhigh", ["low", "high", "xhigh"]), {
    model: "provider/gemini-4-hydrogen",
    thoughtLevel: "xhigh",
  })
})

test("S5: an empty or undefined id yields no model", () => {
  assert.deepEqual(splitModelVariant("", ["low"]), { model: undefined })
  assert.deepEqual(splitModelVariant(undefined, ["low"]), { model: undefined })
})
