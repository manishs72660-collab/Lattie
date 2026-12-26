import test from "node:test";
import assert from "node:assert/strict";
import { summarizeReport } from "../src/utils/evalSummary.js";

test("accuracy ignores answers the judge could not score", () => {
  const row = (correct) => ({ baseline: { judge: { correct } }, agentic: { judge: { correct: true } }, baseline_duration_ms: 10 });
  const out = summarizeReport({ results: [row(true), row(false), row(null)] });
  assert.equal(out.baseline.accuracy, 0.5);
  assert.equal(out.agentic.accuracy, 1);
  assert.equal(out.baseline.avgMs, 10);
  assert.equal(out.agentic.avgMs, null);
});