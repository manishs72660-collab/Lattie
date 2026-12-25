import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import mongoose from "mongoose";
import { z } from "zod";
import { env } from "../src/config/env.js";
import { connectDB } from "../src/config/db.js";
import { User, IngestionLifecycle } from "../src/models/index.js";
import { listReadyDocuments, listDocuments } from "../src/utils/documentStore.js";
import { qdrant, COLLECTION, userFilter } from "../src/config/qdrant.js";
import { makeStructuredLLM } from "../src/utils/llm.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultOutput = path.resolve(here, "../eval/questions.json");
const outputPath = path.resolve(process.env.EVAL_OUTPUT_PATH || defaultOutput);

async function main() {
  if (!process.env.EVAL_EMAIL) throw new Error("Set EVAL_EMAIL to an existing evaluation user.");
  if (!env.GROQ_API_KEY || !env.GOOGLE_API_KEY) throw new Error("Missing GROQ_API_KEY or GOOGLE_API_KEY.");
  await connectDB();
  const user = await User.findOne({ email: process.env.EVAL_EMAIL.trim().toLowerCase() });
  if (!user) throw new Error(`Evaluation user not found: ${process.env.EVAL_EMAIL}`);

  const readyDocs = await listReadyDocuments(String(user._id), 100);
  if (!readyDocs.length) throw new Error("No ready documents available for question generation.");

  const filter = userFilter(String(user._id), "chunk");
  const chunks = [];
  let offset;
  do {
    const page = await qdrant.scroll(COLLECTION, {
      filter,
      limit: 500,
      offset,
      with_payload: true,
      with_vector: false,
    });
    chunks.push(...page.points.map((point) => ({
      docId: point.payload.docId,
      file: point.payload.docName,
      text: point.payload.text,
    })));
    offset = page.next_page_offset;
  } while (offset);

  const sourceText = chunks.slice(0, 80).map((chunk, i) =>
    `[${i + 1}] docId=${chunk.docId} file=${chunk.file}\n${String(chunk.text).slice(0, 1800)}`
  ).join("\n\n");

  const schema = z.object({
    questions: z.array(z.object({
      type: z.enum(["factual", "multi_hop", "unanswerable"]),
      question: z.string(),
      expected: z.string(),
      relevant_doc_ids: z.array(z.string()).optional(),
    })).min(1).max(25),
  });
  const result = await makeStructuredLLM()
    .withStructuredOutput(schema, { name: "evaluation_questions", method: "jsonSchema" })
    .invoke(`Generate evaluation questions only from this source text. Create factual, multi-hop, and unanswerable questions where supported. Do not invent facts. For unanswerable questions, expected must say the documents do not contain the information. Include relevant_doc_ids only when inferable. Return 15 questions when enough source material exists.\n\nSOURCE TEXT:\n${sourceText}`);

  const existing = fs.existsSync(outputPath)
    ? JSON.parse(fs.readFileSync(outputPath, "utf8"))
    : [];
  const known = new Set(existing.map((item) => `${item.type}:${item.question}`.trim().toLowerCase()));
  let added = 0;
  for (const item of result.questions) {
    const key = `${item.type}:${item.question}`.trim().toLowerCase();
    if (!known.has(key)) {
      existing.push({
        type: item.type,
        question: item.question,
        expected: item.expected,
        ...(item.relevant_doc_ids?.length ? { relevant_doc_ids: [...new Set(item.relevant_doc_ids)] } : {}),
      });
      known.add(key);
      added++;
    }
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(existing, null, 2)}\n`);
  console.log(`Saved ${added} new question(s); ${existing.length} total in ${outputPath}`);
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
