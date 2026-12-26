import test from "node:test";
import assert from "node:assert/strict";
import { tokenize, documentSparseVector, querySparseVector } from "../src/utils/sparse.js";

test("tokenize drops common words and keeps names and numbers", () => {
  assert.deepEqual(tokenize("Who is the CTO of Nimbus in 2018?"), ["cto", "nimbus", "2018"]);
});

test("sparse vectors have unique indices with one value each", () => {
  const v = documentSparseVector("Nimbus Nimbus raised funds");
  assert.equal(v.indices.length, 3);
  assert.equal(new Set(v.indices).size, v.values.length);
});

test("a question and a chunk share the same index for the same word", () => {
  const [index] = querySparseVector("NIMBUS").indices;
  assert.ok(documentSparseVector("about nimbus systems").indices.includes(index));
});