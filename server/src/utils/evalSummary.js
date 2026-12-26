// Turns a raw eval report into the small shape the dashboard needs (no answers, no email).
const average = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

export function summarizeReport(report) {
  const rows = report.results || [];
  // Compare both systems on exactly the same questions.
  const common = rows.filter((r) => typeof r.baseline?.judge?.correct === "boolean" && typeof r.agentic?.judge?.correct === "boolean");
  const system = (name) => {
    const correct = common.filter((r) => r[name].judge.correct).length;
    const times = common.map((r) => r[`${name}_duration_ms`]).filter((t) => typeof t === "number");
    return { correct, judged: common.length, accuracy: common.length ? correct / common.length : null, avgMs: average(times) };
  };
  return {
    timestamp: report.timestamp,
    total: rows.length,
    scored: common.length,
    baseline: system("baseline"),
    agentic: system("agentic"),
    questions: rows.map((r) => ({
      question: r.question,
      type: r.type,
      baseline: r.baseline?.judge?.correct ?? null,
      agentic: r.agentic?.judge?.correct ?? null,
    })),
  };
}