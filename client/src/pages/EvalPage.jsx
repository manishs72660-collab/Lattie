import { useEffect, useState } from "react";
import { api } from "../api";

const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const secs = (ms) => (ms == null ? "–" : `${(ms / 1000).toFixed(1)}s`);
const mark = (x) => (x == null ? "–" : x ? "✓" : "✗");
const SYSTEMS = [["baseline", "Plain vector RAG"], ["agentic", "Lattice agent"]];

export default function EvalPage() {
  const [reports, setReports] = useState(null);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);

  useEffect(() => { api("/eval").then((d) => setReports(d.reports)).catch((e) => setError(e.message)); }, []);
  const report = reports?.[index];

  return (
    <div className="h-full overflow-y-auto px-4 pb-8 pt-14 md:px-8 md:pt-8">
      <div className="mx-auto max-w-3xl space-y-5">
        <h2 className="text-2xl font-bold tracking-tight">Evaluation</h2>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {reports?.length === 0 && <p className="text-sm text-muted">No reports yet. Run npm run eval in the server folder.</p>}
        {report && (
          <>
            <select value={index} onChange={(e) => setIndex(Number(e.target.value))} aria-label="Report" className="rounded-lg border border-line bg-white px-3 py-2 text-sm">
              {reports.map((r, i) => <option key={r.timestamp} value={i}>{new Date(r.timestamp).toLocaleString()} ({r.total} questions)</option>)}
            </select>
            <div className="grid gap-3 sm:grid-cols-2">
              {SYSTEMS.map(([key, label]) => (
                <div key={key} className="rounded-xl border border-line bg-panel p-4">
                  <p className="text-sm text-muted">{label}</p>
                  <p className="text-3xl font-bold">{pct(report[key].accuracy)}</p>
                  <div className="my-2 h-2 rounded-full bg-line"><div className="h-full rounded-full bg-vector" style={{ width: `${(report[key].accuracy || 0) * 100}%` }} /></div>
                  <p className="text-sm text-muted">{report[key].correct} of {report[key].judged} correct, {secs(report[key].avgMs)} average</p>
                </div>
              ))}
            </div>
            {report.scored < report.total && (
              <p role="alert" className="text-sm text-danger">Incomplete run: both systems were scored on only {report.scored} of {report.total} questions.</p>
            )}
            <p className="text-xs text-muted">Correctness is judged by an LLM, not by a human.</p>
            <div className="overflow-x-auto rounded-xl border border-line bg-panel">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b border-line"><th className="p-3">Question</th><th className="p-3">Type</th><th className="p-3">Plain</th><th className="p-3">Agent</th></tr></thead>
                <tbody>
                  {report.questions.map((q, i) => (
                    <tr key={i} className="border-b border-line last:border-0">
                      <td className="p-3">{q.question}</td><td className="p-3">{q.type}</td><td className="p-3">{mark(q.baseline)}</td><td className="p-3">{mark(q.agentic)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}