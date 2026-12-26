// Keyword (sparse) vectors for hybrid search. Qdrant adds the IDF part itself.
const STOPWORDS = new Set(
  "a an and are as at be been but by did do does for from had has have he her his how i in is it its of on or she that the their them then there these they this to was we were what when where which who whom why will with you your".split(" ")
);

export function tokenize(text) {
  const words = String(text || "").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  return words.filter((word) => !STOPWORDS.has(word));
}

// FNV-1a: maps a word to a stable 32-bit index.
function hash(word) {
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

function toSparse(weights) {
  return { indices: [...weights.keys()], values: [...weights.values()] };
}

// For stored chunks: BM25 term-frequency weight.
export function documentSparseVector(text, avgLength = 100, k1 = 1.2, b = 0.75) {
  const words = tokenize(text);
  const counts = new Map();
  for (const word of words) counts.set(hash(word), (counts.get(hash(word)) || 0) + 1);
  const norm = k1 * (1 - b + (b * words.length) / avgLength);
  for (const [index, tf] of counts) counts.set(index, (tf * (k1 + 1)) / (tf + norm));
  return toSparse(counts);
}

// For questions: every distinct word counts once.
export function querySparseVector(text) {
  return toSparse(new Map(tokenize(text).map((word) => [hash(word), 1])));
}