import mongoose from "mongoose";
const { Schema, model } = mongoose;

export const User = model(
  "User",
  new Schema(
    {
      name: { type: String, required: true, trim: true },
      email: { type: String, required: true, unique: true, lowercase: true, trim: true },
      password: { type: String, required: true, select: false },
    },
    { timestamps: true }
  )
);

export const IngestionLifecycle = model(
  "IngestionLifecycle",
  new Schema(
    {
      docId: { type: String, required: true, index: true },
      userId: { type: String, required: true, index: true },
      jobId: { type: String, required: true, unique: true },
      status: { type: String, enum: ["processing", "ready", "failed", "deleted"], default: "processing" },
      deletedAt: { type: Date, default: null },
      lockOwner: { type: String, default: null },
      lockExpiresAt: { type: Date, default: null },
    },
    { timestamps: true }
  )
);
