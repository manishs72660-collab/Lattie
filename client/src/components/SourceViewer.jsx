import { useEffect, useState } from "react";
import { API } from "../api";

// Side panel: the exact passage that was used, plus the original file opened at that page.
export default function SourceViewer({ source, onClose }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let objectUrl = "";
    let cancelled = false;
    setUrl("");
    setError("");
    (async () => {
      const res = await fetch(`${API}/documents/${source.docId}/file`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Could not open the file");
      const blob = await res.blob();
      if (cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    })().catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source.docId]);

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const page = source.page ? `#page=${source.page}` : "";

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-ink/40" onClick={onClose}>
      <aside role="dialog" aria-label="Source" className="flex h-full w-full max-w-2xl flex-col gap-3 bg-panel p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <p className="font-semibold">[{source.n}] {source.file}{source.page ? `, p.${source.page}` : ""}</p>
          <button onClick={onClose} className="text-sm text-muted hover:text-ink">Close</button>
        </div>
        {source.snippet && (
          <mark className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg bg-yellow-100 p-3 text-sm text-ink">{source.snippet}</mark>
        )}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {!url && !error && <p className="text-sm text-muted">Opening file…</p>}
        {url && (
          <>
            <a href={url + page} target="_blank" rel="noreferrer" className="text-sm text-vector hover:underline">Open in a new tab</a>
            <iframe key={url + page} src={url + page} title={source.file} className="min-h-0 flex-1 rounded-lg border border-line bg-white" />
          </>
        )}
      </aside>
    </div>
  );
}