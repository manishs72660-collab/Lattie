import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import mongoose from "mongoose";
import { z } from "zod";
import { env } from "../src/config/env.js";
import { connectDB } from "../src/config/db.js";
import { User } from "../src/models/index.js";
import { vectorSearch } from "../src/retrievers/vector.js";
import { runAgent } from "../src/agent/workflow.js";
import { makeLLM, makeStructuredLLM, asText } from "../src/utils/llm.js";
import { formatContext } from "../src/agent/nodes.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const datasetPath = path.resolve(process.env.EVAL_DATASET_PATH || path.resolve(here, "../eval/questions.json"));
const reportDir = path.resolve(process.env.EVAL_REPORT_DIR || path.resolve(here, "../eval/reports"));

const progressPath = path.resolve(here, "../eval/progress.json");
const PAUSE_MS = Number(process.env.EVAL_PAUSE_MS ?? 30_000); // stays under per-minute limits

// Hide LangChain's harmless "unknown model" token-count warning.
const originalWarn = console.warn;
console.warn = (...args) => {
  if (!String(args[0]).startsWith("Failed to calculate number of tokens")) originalWarn(...args);
};

const scored = (side) => typeof side?.judge?.correct === "boolean";
const complete = (row) => scored(row?.baseline) && scored(row?.agentic);

const judgeSchema = z.object({
  correct: z.boolean(),
  reason: z.string(),
});

async function judge(question, expected, answer) {
  const out = await makeStructuredLLM()
    .withStructuredOutput(judgeSchema, { name: "answer_correctness", method: "jsonSchema" })
    .invoke(`Judge whether the candidate answer is substantively correct for the question. A refusal or statement that the documents do not contain information is correct for an unanswerable question. Return only the structured result.\n\nQuestion: ${question}\nExpected: ${expected}\nCandidate: ${answer}`);
  return out;
}

async function runBaseline(userId, question) {
  const started = performance.now();
  const documents = await vectorSearch(userId, question, env.RAG_TOP_K, { hybrid: false });
  const context = documents.length ? formatContext(documents) : "(no relevant context was found)";
  const result = await makeLLM({ temperature: 0.2 }).invoke([
    ["system", "Answer using ONLY the numbered context. If the context is insufficient, say that the documents do not contain enough information. Cite sources inline where available."],
    ["human", `Context:\n${context}\n\nQuestion: ${question}`],
  ]);
  return {
    answer: asText(result.content),
    documents,
    duration_ms: Math.round(performance.now() - started),
  };
}

async function runAgentic(userId, question) {
  const started = performance.now();
  const state = await runAgent(userId, question);
  return {
    answer: state.generation || "",
    documents: state.documents || [],
    route: state.route,
    grounded: state.grounded,
    duration_ms: Math.round(performance.now() - started),
  };
}

function metricsByType(results) {
  const types = ["factual", "multi_hop", "unanswerable"];
  return Object.fromEntries(types.map((type) => {
    const rows = results.filter((row) => row.type === type);
    const avg = (key) => rows.length ? rows.reduce((sum, row) => sum + (row[key] || 0), 0) / rows.length : null;
    return [type, {
      total: rows.length,
      successful: rows.filter((row) => row.status === "success").length,
      failed: rows.filter((row) => row.status === "failed").length,
      baseline_judged_correct: rows.filter((row) => row.baseline?.judge?.correct === true).length,
      agentic_judged_correct: rows.filter((row) => row.agentic?.judge?.correct === true).length,
      baseline_retrieval_hit_rate: retrievalHitRate(rows, "baseline"),
      agentic_retrieval_hit_rate: retrievalHitRate(rows, "agentic"),
      average_duration_ms: {
        baseline: avg("baseline_duration_ms"),
        agentic: avg("agentic_duration_ms"),
      },
    }];
  }));
}

function retrievalHitRate(rows, system) {
  const withGroundTruth = rows.filter((row) => row.relevant_doc_ids?.length);
  if (!withGroundTruth.length) return null;
  const hits = withGroundTruth.filter((row) =>
    row[system]?.retrieved_doc_ids?.some((docId) => row.relevant_doc_ids.includes(docId))
  ).length;
  return hits / withGroundTruth.length;
}

async function main() {
  if (!process.env.EVAL_EMAIL) throw new Error("Set EVAL_EMAIL to an existing evaluation user.");
  if (!fs.existsSync(datasetPath)) throw new Error(`Evaluation dataset not found: ${datasetPath}`);
  await connectDB();
  const user = await User.findOne({ email: process.env.EVAL_EMAIL.trim().toLowerCase() });
  if (!user) throw new Error(`Evaluation user not found: ${process.env.EVAL_EMAIL}`);

  const questions = JSON.parse(fs.readFileSync(datasetPath, "utf8"));
  if (!Array.isArray(questions) || !questions.length) throw new Error("Evaluation dataset is empty.");

  // Finished answers are kept in progress.json, so a rate-limited run can be continued.
  const signature = JSON.stringify([String(user._id), env.GROQ_CHAT_MODEL, env.GROQ_STRUCTURED_MODEL, env.RAG_TOP_K, env.RAG_MIN_SCORE]);
  let saved = {};
  if (fs.existsSync(progressPath)) {
    const progress = JSON.parse(fs.readFileSync(progressPath, "utf8"));
    if (progress.signature === signature) saved = progress.rows;
    else console.log("Settings changed since the last run, starting again.");
  }
  const save = () => fs.writeFileSync(progressPath, JSON.stringify({ signature, rows: saved }, null, 2));

  const results = [];
  let called = false;
  for (const [index, item] of questions.entries()) {
    const previous = saved[item.question];
    const row = {
      ...previous,
      type: item.type,
      question: item.question,
      expected: item.expected,
      relevant_doc_ids: item.relevant_doc_ids || item.ground_truth_doc_ids || [],
    };
    console.log(`[${index + 1}/${questions.length}] ${complete(row) ? "(already done) " : ""}${item.question}`);

    if (!complete(row)) {
      if (called) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      called = true;
      const errors = [];
      for (const [name, run] of [["baseline", runBaseline], ["agentic", runAgentic]]) {
        if (scored(row[name])) continue; // do not pay for it twice
        try {
          const out = await run(String(user._id), item.question);
          const verdict = await judge(item.question, item.expected, out.answer);
          row[name] = {
            answer: out.answer,
            judge: verdict,
            route: out.route,
            grounded: out.grounded,
            retrieved_doc_ids: [...new Set(out.documents.map((doc) => doc.metadata?.docId).filter(Boolean))],
          };
          row[`${name}_duration_ms`] = out.duration_ms;
        } catch (error) {
          errors.push(error.message);
          row[name] = { execution_error: error.message };
          row[`${name}_duration_ms`] = null;
        }
      }
      saved[item.question] = row;
      save();

      if (errors.some((message) => /429|rate limit/i.test(message))) {
        console.log(`\nRate limit reached. Progress is saved. Run "npm run eval" again later.\n${errors[0].split("\n")[0]}`);
        await mongoose.disconnect();
        return;
      }
    }
    row.status = complete(row) ? "success" : "failed";
    results.push(row);
  }

  const report = {
    timestamp: new Date().toISOString(),
    configuration: {
      dataset_path: datasetPath,
      rag_top_k: env.RAG_TOP_K,
      rag_min_score: env.RAG_MIN_SCORE,
      embedding_model: env.GEMINI_EMBEDDING_MODEL,
      chat_model: env.GROQ_CHAT_MODEL,
      judge_model: env.GROQ_STRUCTURED_MODEL,
      baseline: "Qdrant vector retrieval followed by GROQ generation",
      agentic: "Existing LangGraph vector/graph/web routing pipeline",
    },
    summary: {
      total_questions: results.length,
      successful_executions: results.filter((row) => row.status === "success").length,
      failed_executions: results.filter((row) => row.status === "failed").length,
      human_verified_correct: null,
      metric_definitions: {
        llm_judged_correct: "Non-objective automated judge result",
        retrieval_hit_rate: "At least one retrieved chunk belongs to a relevant_doc_ids ground-truth document",
        human_verified_correct: "Must be populated separately by human evaluation",
      },
    },
    by_type: metricsByType(results),
    results,
  };

  fs.mkdirSync(reportDir, { recursive: true });
  const reportPath = path.join(reportDir, `evaluation-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report.summary, null, 2));
  console.log(`Complete report: ${reportPath}`);
  if (results.every(complete)) fs.rmSync(progressPath, { force: true });
  else console.log('Some questions failed. Run "npm run eval" again to retry only those.');
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});