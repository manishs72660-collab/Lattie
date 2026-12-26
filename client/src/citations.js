// Turns [1] (or 【1】) in an answer into a markdown link "#cite-1". Code blocks are left alone.
export function linkCitations(text = "", sources = []) {
  const known = new Set(sources.map((s) => s.n));
  return String(text)
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(/(?:\[(\d+)\]|【(\d+)】)(?!\()/g, (match, a, b) => {
            const n = Number(a || b);
            return known.has(n) ? `[\\[${n}\\]](#cite-${n})` : match;
          })
    )
    .join("");
}