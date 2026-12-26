import dns from "node:dns/promises";
import mongoose from "mongoose";
import { env } from "./env.js";

// Some networks refuse MongoDB Atlas SRV lookups, so use public DNS servers.
dns.setServers(["1.1.1.1", "8.8.8.8"]);

export async function connectDB() {
  mongoose.set("strictQuery", true);
  await mongoose.connect(env.MONGODB_URI);
  console.log("MongoDB connected");
}