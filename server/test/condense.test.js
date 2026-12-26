import test from "node:test";
import assert from "node:assert/strict";

process.env.GROQ_API_KEY ||= "test";
process.env.GOOGLE_API_KEY ||= "test";
process.env.QDRANT_URL ||= "http://localhost:6333";

const { ChatOpenAI } = await import("@langchain/openai");
const { condense } = await import("../src/agent/nodes.js");

const base = { question: "Who is its CTO?", query: "Who is its CTO?" };

test("no history leaves the question unchanged", async () => {
  assert.deepEqual(await condense({ ...base, history: [] }), { query: base.query });
});

test("a follow-up is replaced by the standalone question", async (t) => {
  t.mock.method(ChatOpenAI.prototype, "invoke", async () => ({ content: "Who is the CTO of Nimbus Systems?" }));
  const out = await condense({ ...base, history: [{ role: "user", content: "Tell me about Nimbus Systems" }] });
  assert.equal(out.question, "Who is the CTO of Nimbus Systems?");
  assert.equal(out.query, out.question);
});

test("an LLM failure falls back to the original question", async (t) => {
  t.mock.method(ChatOpenAI.prototype, "invoke", async () => { throw new Error("down"); });
  const out = await condense({ ...base, history: [{ role: "user", content: "hi" }] });
  assert.deepEqual(out, { query: base.query });
});