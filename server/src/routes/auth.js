import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { User } from "../models/index.js";
import { env } from "../config/env.js";
import { auth } from "../middleware/auth.js";
import { limit } from "../middleware/rateLimit.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { validate } from "../middleware/validate.js";
import { z } from "zod";

const router = Router();
const sign = (u) => jwt.sign({ id: String(u._id), email: u.email }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
const publicUser = (u) => ({ id: String(u._id), name: u.name, email: u.email });
const credentialsSchema = z.object({
  email: z.string({ required_error: "Email is required" }).trim().email("Enter a valid email").max(254),
  password: z.string({ required_error: "Password is required" }).min(6, "Password must be 6+ characters").max(128),
});
const registerSchema = credentialsSchema.extend({
  name: z.string({ required_error: "Name is required" }).trim().min(2, "Name must be at least 2 characters").max(100),
});

router.post("/register", limit("register", 10, 3600, (r) => r.ip), validate(registerSchema), asyncHandler(async (req, res) => {
  const { name, email, password } = req.body;
  if (await User.findOne({ email: email.toLowerCase() })) return res.status(409).json({ error: "This email is already registered" });
  const user = await User.create({ name, email, password: await bcrypt.hash(password, 10) });
  res.status(201).json({ token: sign(user), user: publicUser(user) });
}));

router.post("/login", limit("login", 20, 900, (r) => r.ip), validate(credentialsSchema), asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const user = await User.findOne({ email: email.toLowerCase() }).select("+password");
  if (!user || !(await bcrypt.compare(password, user.password))) return res.status(401).json({ error: "Wrong email or password" });
  res.json({ token: sign(user), user: publicUser(user) });
}));

router.get("/me", auth, asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id);
  if (!user) return res.status(401).json({ error: "Account not found" });
  res.json({ user: publicUser(user) });
}));

export default router;
