import { Router } from "express";
import multer from "multer";
import { randomUUID } from "crypto";
import { auth } from "../middleware/auth.js";
import { limit } from "../middleware/rateLimit.js";
import { ingestDocument } from "../ingestion/ingest.js";
import { env } from "../config/env.js";
import { createDocument, deleteDocumentData, getDocument, listDocuments } from "../utils/documentStore.js";
import { deleteOriginal, downloadOriginal, uploadOriginal } from "../utils/cloudinary.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { validateParams } from "../middleware/validate.js";
import { z } from "zod";

const router = Router();
router.use(auth);
const docParams = z.object({ id: z.string().trim().min(1).max(128) });

const ALLOWED = [".pdf", ".txt", ".md"];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_FILE_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = ALLOWED.some((ext) => file.originalname.toLowerCase().endsWith(ext));
    cb(ok ? null : new Error("Only PDF, TXT and MD files are supported"), ok);
  },
});

router.get("/", asyncHandler(async (req, res) => {
  res.json({ documents: await listDocuments(req.user.id) });
}));

router.post("/upload", limit("upload", 10, 3600), (req, res, next) => {
  upload.single("file")(req, res, (error) => {
    if (error) {
      return res.status(400).json({
        error: error.code === "LIMIT_FILE_SIZE" ? `File is larger than ${env.MAX_FILE_MB} MB` : error.message,
      });
    }
    next();
  });
}, asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose a file to upload" });

  const docId = randomUUID();
  let uploaded;
  try {
    uploaded = await uploadOriginal(req.file.buffer, docId);
    const created = await createDocument({
      docId,
      userId: req.user.id,
      name: req.file.originalname,
      size: req.file.size,
      cloudinaryPublicId: uploaded.public_id,
    });
    res.status(202).json({ document: created.document });
    void ingestDocument({
      docId,
      userId: req.user.id,
      jobId: created.jobId,
      buffer: req.file.buffer,
      mimetype: req.file.mimetype,
      filename: req.file.originalname,
    });
  } catch (error) {
    if (uploaded?.public_id) {
      try {
        await deleteOriginal(uploaded.public_id);
      } catch (cleanupError) {
        console.error("Could not clean up failed upload:", cleanupError);
      }
    }
    console.error("Document upload failed:", error);
    res.status(502).json({ error: "Could not store the uploaded document. Check Qdrant and Cloudinary configuration." });
  }
}));

// The original file, only for its owner (used by the citation viewer).
router.get("/:id/file", validateParams(docParams), asyncHandler(async (req, res) => {
  const document = await getDocument(req.user.id, req.params.id);
  if (!document?.cloudinaryPublicId) return res.status(404).json({ error: "This document no longer exists" });
  let file;
  try {
    file = await downloadOriginal(document.cloudinaryPublicId);
  } catch (error) {
    console.error(error.message);
    return res.status(502).json({ error: "Could not fetch the original file from Cloudinary" });
  }
  const isPdf = document.name.toLowerCase().endsWith(".pdf");
  res.set("Content-Type", isPdf ? "application/pdf" : "text/plain; charset=utf-8").send(file);
}));

router.delete("/:id", validateParams(docParams), asyncHandler(async (req, res) => {
  const document = await getDocument(req.user.id, req.params.id);
  await deleteDocumentData(req.user.id, req.params.id);
  if (document?.cloudinaryPublicId) await deleteOriginal(document.cloudinaryPublicId);
  res.json({ ok: true });
}));

export default router;