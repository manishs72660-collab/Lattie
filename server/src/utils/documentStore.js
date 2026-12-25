import { randomUUID } from "crypto";
import { qdrant, COLLECTION, scrollPoints, userFilter } from "../config/qdrant.js";
import { env } from "../config/env.js";
import { IngestionLifecycle } from "../models/index.js";
import { setTimeout as delay } from "node:timers/promises";

const documentFilter = (userId, docId) => ({
  must: [
    { key: "userId", match: { value: userId } },
    { key: "recordType", match: { value: "document" } },
    { key: "docId", match: { value: docId } },
  ],
});

const publicDocument = ({ cloudinaryPublicId, ingestionJobId, ...document }) => ({
  ...document,
  _id: document.docId,
});

export async function createDocument({ userId, name, size, cloudinaryPublicId, docId = randomUUID() }) {
  const jobId = randomUUID();
  const point = {
    id: docId,
    vector: [1, ...Array(env.GEMINI_EMBEDDING_DIM - 1).fill(0)],
    payload: {
      userId,
      docId,
      recordType: "document",
      name,
      size,
      cloudinaryPublicId,
      status: "processing",
      stage: "Queued",
      progress: 0,
      ingestionJobId: jobId,
      createdAt: new Date().toISOString(),
    },
  };
  await IngestionLifecycle.create({ docId, userId, jobId, status: "processing" });
  await qdrant.upsert(COLLECTION, { points: [point], wait: true });
  return { document: publicDocument(point.payload), jobId };
}

export async function updateDocument(userId, docId, changes) {
  const { points } = await scrollPoints(documentFilter(userId, docId), 1);
  if (!points.length) throw new Error("Document record not found");
  await qdrant.setPayload(COLLECTION, {
    points: [points[0].id],
    payload: changes,
    wait: true,
  });
}

export async function getDocument(userId, docId) {
  const { points } = await scrollPoints(documentFilter(userId, docId), 1);
  return points[0]?.payload || null;
}

export async function listDocuments(userId) {
  const documents = [];
  let offset;
  do {
    const page = await scrollPoints(userFilter(userId, "document"), 1000, offset);
    documents.push(...page.points.map((point) => publicDocument(point.payload)));
    offset = page.next_page_offset;
  } while (offset);
  return documents
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function listReadyDocuments(userId, limit = 10) {
  const filter = {
    must: [
      ...userFilter(userId, "document").must,
      { key: "status", match: { value: "ready" } },
    ],
  };
  const { points } = await scrollPoints(filter, limit);
  return points.map((point) => point.payload);
}

export async function deleteDocumentData(userId, docId) {
  await IngestionLifecycle.findOneAndUpdate(
    { userId, docId, deletedAt: null },
    { $set: { status: "deleted", deletedAt: new Date() } },
    { new: true }
  );
  const lifecycleExists = await IngestionLifecycle.exists({ userId, docId });
  if (!lifecycleExists) {
    await qdrant.delete(COLLECTION, {
      filter: {
        must: [
          { key: "userId", match: { value: userId } },
          { key: "docId", match: { value: docId } },
        ],
      },
      wait: true,
    });
    return;
  }
  const deletionOwner = randomUUID();
  let locked = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    const now = new Date();
    locked = await IngestionLifecycle.findOneAndUpdate(
      {
        userId,
        docId,
        deletedAt: { $ne: null },
        $or: [
          { lockOwner: null },
          { lockExpiresAt: null },
          { lockExpiresAt: { $lte: now } },
        ],
      },
      { $set: { lockOwner: deletionOwner, lockExpiresAt: new Date(Date.now() + 120_000) } },
      { new: true }
    ).lean();
    if (locked) break;
    await delay(50 * (attempt + 1));
  }
  if (!locked) throw new Error("Could not acquire document deletion lifecycle lock");
  try {
    await qdrant.delete(COLLECTION, {
      filter: {
        must: [
          { key: "userId", match: { value: userId } },
          { key: "docId", match: { value: docId } },
        ],
      },
      wait: true,
    });
  } finally {
    await IngestionLifecycle.updateMany(
      { userId, docId, lockOwner: deletionOwner },
      { $set: { lockOwner: null, lockExpiresAt: null } }
    );
  }
}

export async function isIngestionJobActive(userId, docId, jobId) {
  const lifecycle = await IngestionLifecycle.findOne({ userId, docId, jobId }).lean();
  return Boolean(lifecycle && lifecycle.status !== "deleted" && !lifecycle.deletedAt);
}

export async function runWithIngestionLock(userId, docId, jobId, operation) {
  const owner = randomUUID();
  let lifecycle;
  for (let attempt = 0; attempt < 10; attempt++) {
    const now = new Date();
    lifecycle = await IngestionLifecycle.findOneAndUpdate(
      {
        userId,
        docId,
        jobId,
        deletedAt: null,
        status: { $ne: "deleted" },
        $or: [
          { lockOwner: null },
          { lockExpiresAt: null },
          { lockExpiresAt: { $lte: now } },
        ],
      },
      { $set: { lockOwner: owner, lockExpiresAt: new Date(Date.now() + 120_000) } },
      { new: true }
    ).lean();
    if (lifecycle) break;
    await delay(50 * (attempt + 1));
  }
  if (!lifecycle) return { ok: false, stale: true };

  try {
    if (lifecycle.deletedAt || lifecycle.status === "deleted") return { ok: false, stale: true };
    return { ok: true, value: await operation() };
  } finally {
    await IngestionLifecycle.findOneAndUpdate(
      { userId, docId, jobId, lockOwner: owner },
      { $set: { lockOwner: null, lockExpiresAt: null } }
    ).catch(() => {});
  }
}

export async function setIngestionLifecycleStatus(userId, docId, jobId, status) {
  return runWithIngestionLock(userId, docId, jobId, async () => {
    await IngestionLifecycle.updateOne(
      { userId, docId, jobId, deletedAt: null, status: { $ne: "deleted" } },
      { $set: { status } }
    );
  });
}
