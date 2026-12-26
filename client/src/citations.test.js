import test from "node:test";
import assert from "node:assert/strict";
import { linkCitations } from "./citations.js";

test("links known citations only, outside code", () => {
  const out = linkCitations("A [1] B 【2】 C [9] `x[1]`", [{ n: 1 }, { n: 2 }]);
  assert.equal(out, "A [\\[1\\]](#cite-1) B [\\[2\\]](#cite-2) C [9] `x[1]`");
});