import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { asyncHandler } from "../src/utils/asyncHandler.js";
import { validate } from "../src/middleware/validate.js";
import { IngestionLifecycle } from "../src/models/index.js";
import { isIngestionJobActive } from "../src/utils/documentStore.js";

test("asyncHandler forwards rejected promises to Express error middleware", async () => {
  const failure = new Error("database unavailable");
  let forwarded;
  const handler = asyncHandler(async () => { throw failure; });
  await handler({}, {}, (error) => { forwarded = error; });
  assert.equal(forwarded, failure);
});

test("Zod validation rejects numeric and missing emails", () => {
  const schema = z.object({
    email: z.string().trim().email(),
    password: z.string().min(6).max(128),
  });
  for (const body of [
    { email: 1, password: "test123" },
    { password: "test123" },
    { email: "not-an-email", password: "test123" },
    { email: "valid@example.com", password: 123 },
    {},
  ]) {
    assert.equal(schema.safeParse(body).success, false);
  }
});

test("validation middleware returns 400 instead of calling string methods", () => {
  const schema = z.object({ email: z.string().email(), password: z.string().min(6) });
  const middleware = validate(schema);
  let status;
  let json;
  middleware(
    { body: { email: 1, password: "test123" } },
    { status(code) { status = code; return this; }, json(body) { json = body; return body; } },
    () => assert.fail("validation should stop"),
  );
  assert.equal(status, 400);
  assert.ok(json.error);
});

test("deleted ingestion lifecycle rejects stale jobs", async () => {
  const originalFindOne = IngestionLifecycle.findOne;
  try {
    IngestionLifecycle.findOne = () => ({
      lean: async () => ({
        userId: "user-1",
        docId: "doc-1",
        jobId: "old-job",
        status: "deleted",
        deletedAt: new Date(),
      }),
    });
    assert.equal(await isIngestionJobActive("user-1", "doc-1", "old-job"), false);
  } finally {
    IngestionLifecycle.findOne = originalFindOne;
  }
});
