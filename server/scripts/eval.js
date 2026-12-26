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

  const results = [];
  for (const item of questions) {
    const row = {
      type: item.type,
      question: item.question,
      expected: item.expected,
      relevant_doc_ids: item.relevant_doc_ids || item.ground_truth_doc_ids || [],
    };
    try {
      const baseline = await runBaseline(String(user._id), item.question);
      let baselineJudge = null;
      try {
        baselineJudge = await judge(item.question, item.expected, baseline.answer);
      } catch (error) {
        baselineJudge = { correct: null, reason: `LLM judge failed: ${error.message}` };
      }
      row.baseline = {
        answer: baseline.answer,
        judge: baselineJudge,
        retrieved_doc_ids: [...new Set(baseline.documents.map((doc) => doc.metadata?.docId).filter(Boolean))],
      };
      row.baseline_duration_ms = baseline.duration_ms;
    } catch (error) {
      row.baseline = { execution_error: error.message };
      row.baseline_duration_ms = null;
    }

    try {
      const agentic = await runAgentic(String(user._id), item.question);
      let agenticJudge = null;
      try {
        agenticJudge = await judge(item.question, item.expected, agentic.answer);
      } catch (error) {
        agenticJudge = { correct: null, reason: `LLM judge failed: ${error.message}` };
      }
      row.agentic = {
        answer: agentic.answer,
        judge: agenticJudge,
        route: agentic.route,
        grounded: agentic.grounded,
        retrieved_doc_ids: [...new Set(agentic.documents.map((doc) => doc.metadata?.docId).filter(Boolean))],
      };
      row.agentic_duration_ms = agentic.duration_ms;
      row.status = row.baseline?.execution_error || row.agentic?.execution_error ? "failed" : "success";
    } catch (error) {
      row.agentic = { execution_error: error.message };
      row.agentic_duration_ms = null;
      row.status = "failed";
    }
    results.push(row);
  }

  const report = {
    timestamp: new Date().toISOString(),
    configuration: {
      dataset_path: datasetPath,
      eval_email: process.env.EVAL_EMAIL,
      rag_top_k: env.RAG_TOP_K,
      rag_min_score: env.RAG_MIN_SCORE,
      embedding_model: env.GEMINI_EMBEDDING_MODEL,
      chat_model: env.GROQ_CHAT_MODEL,
      judge_model: "openai/gpt-oss-120b",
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
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});