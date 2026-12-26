import { qdrant, COLLECTION, SPARSE_VECTOR, userFilter } from "../config/qdrant.js";
import { env } from "../config/env.js";
import { embedQuery } from "../utils/embeddings.js";
import { querySparseVector } from "../utils/sparse.js";

const toDoc = (point) => ({
  pageContent: point.payload.text,
  metadata: {
    type: "vector",
    file: point.payload.docName,
    page: point.payload.page,
    docId: point.payload.docId,
    chunkId: String(point.id),
    score: point.score,
  },
});

export async function vectorSearch(userId, query, k = env.RAG_TOP_K, { hybrid = true } = {}) {
  const vector = await embedQuery(query);
  const filter = userFilter(userId, "chunk");
  const sparse = querySparseVector(query);
  const common = { limit: k, filter, with_payload: true, with_vector: false };

  // Dense only: used by the eval baseline, or when the question has no keywords.
  if (!hybrid || !sparse.indices.length) {
    const { points } = await qdrant.query(COLLECTION, { ...common, query: vector, score_threshold: env.RAG_MIN_SCORE });
    return points.map(toDoc);
  }

  // Hybrid: run both searches, then merge the two rankings (Reciprocal Rank Fusion).
  const { points } = await qdrant.query(COLLECTION, {
    ...common,
    prefetch: [
      { query: vector, filter, limit: k * 4, score_threshold: env.RAG_MIN_SCORE },
      { query: sparse, using: SPARSE_VECTOR, filter, limit: k * 4 },
    ],
    query: { fusion: "rrf" },
  });
  return points.map(toDoc);
}