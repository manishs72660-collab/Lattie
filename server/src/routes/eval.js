import { Router } from "express";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auth } from "../middleware/auth.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { summarizeReport } from "../utils/evalSummary.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../eval/reports");
const router = Router();
router.use(auth);

// Newest 10 reports written by `npm run eval`.
router.get("/", asyncHandler(async (_req, res) => {
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith(".json")).sort().reverse().slice(0, 10);
  const reports = [];
  for (const file of files) {
    try {
      reports.push(summarizeReport(JSON.parse(await readFile(path.join(dir, file), "utf8"))));
    } catch (e) {
      console.warn("Skipping unreadable eval report:", file, e.message);
    }
  }
  res.json({ reports });
}));

export default router;