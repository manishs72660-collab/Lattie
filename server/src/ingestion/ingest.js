import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { randomUUID } from "crypto";
import { qdrant, COLLECTION, SPARSE_VECTOR } from "../config/qdrant.js";
import { documentSparseVector } from "../utils/sparse.js";
import { isIngestionJobActive, runWithIngestionLock, setIngestionLifecycleStatus, updateDocument } from "../utils/documentStore.js";
import { extractPages } from "./extract.js";
import { buildGraph } from "./graphBuilder.js";
import { embedDocuments } from "../utils/embeddings.js";
import { env } from "../config/env.js";

export async function ingestDocument({ docId, userId, jobId, buffer, mimetype, filename }) {
  const update = async (changes) => {
    if (!await isIngestionJobActive(userId, docId, jobId)) return false;
    const guarded = await runWithIngestionLock(userId, docId, jobId, () =>
      updateDocument(userId, docId, changes)
    );
    return guarded.ok;
  };
  try {
    if (!await isIngestionJobActive(userId, docId, jobId)) return;
    await update({ stage: "Reading file", progress: 5 });
    const pages = await extractPages(buffer, mimetype, filename);
    if (!pages.some((page) => page.trim())) throw new Error("No readable text found (scanned PDFs need OCR).");

    await update({ stage: "Splitting into chunks", progress: 15, pages: pages.length });
    const splitter = new RecursiveCharacterTextSplitter({
      chunkSize: env.RAG_CHUNK_SIZE,
      chunkOverlap: env.RAG_CHUNK_OVERLAP,
    });
    const rows = [];
    for (let page = 0; page < pages.length; page++) {
      if (!pages[page].trim()) continue;
      for (const text of await splitter.splitText(pages[page])) {
        rows.push({
          id: randomUUID(),
          text,
          payload: {
            userId,
            docId,
            docName: filename,
            page: page + 1,
            recordType: "chunk",
            text,
            graphEntities: [],
            graphRelations: [],
          },
        });
      }
    }

    if (!rows.length) throw new Error("No text chunks could be created from this file.");
    await update({ stage: "Creating embeddings", progress: 25 });
    const batchSize = 64;
    for (let i = 0; i < rows.length; i += batchSize) {
      const batch = rows.slice(i, i + batchSize);
      if (!await isIngestionJobActive(userId, docId, jobId)) return;
      const vectors = await embedDocuments(batch.map((row) => row.text));
      if (!await isIngestionJobActive(userId, docId, jobId)) return;
      const write = await runWithIngestionLock(userId, docId, jobId, async () => {
        await qdrant.upsert(COLLECTION, {
          points: batch.map((row, index) => ({
            id: row.id,
            // "" is the default (dense) vector
            vector: { "": vectors[index], [SPARSE_VECTOR]: documentSparseVector(row.text) },
            payload: { ...row.payload, ingestionJobId: jobId },
          })),
          wait: true,
        });
      });
      if (!write.ok) return;
      await update({ progress: 25 + Math.round(((i + batch.length) / rows.length) * 35) });
    }

    await update({ chunkCount: rows.length, stage: "Building knowledge graph", progress: 60 });
    const step = Math.max(1, Math.ceil(rows.length / env.MAX_GRAPH_CHUNKS));
    const sample = rows.filter((_, index) => index % step === 0).slice(0, env.MAX_GRAPH_CHUNKS);
    const graph = await buildGraph({
      chunks: sample,
      onProgress: (done, total) => update({ progress: 60 + Math.round((done / total) * 38) }),
      onChunkGraph: (chunkId, payload) =>
        runWithIngestionLock(userId, docId, jobId, () =>
          qdrant.setPayload(COLLECTION, {
            points: [chunkId],
            payload: { ...payload, ingestionJobId: jobId },
            wait: true,
          })
        ),
    });

    const finalWrite = await runWithIngestionLock(userId, docId, jobId, async () => {
      await updateDocument(userId, docId, {
      status: "ready",
      stage: "Ready",
      progress: 100,
      entityCount: graph.entityCount,
      });
    });
    if (finalWrite.ok) await setIngestionLifecycleStatus(userId, docId, jobId, "ready");
  } catch (error) {
    if (!await isIngestionJobActive(userId, docId, jobId)) return;
    console.error("Ingestion failed:", error);
    try {
      await runWithIngestionLock(userId, docId, jobId, async () => {
        await updateDocument(userId, docId, { status: "failed", stage: "Failed", error: error.message?.slice(0, 300) || "Indexing failed" });
      });
      await setIngestionLifecycleStatus(userId, docId, jobId, "failed");
    } catch (updateError) {
      console.error("Could not save ingestion failure status:", updateError);
    }
  }
}