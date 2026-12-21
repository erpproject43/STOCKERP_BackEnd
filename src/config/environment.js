import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(5000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  MONGODB_URI: z.string().min(1).default("mongodb://127.0.0.1:27017/stockerp"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters").default("development-only-change-this-secret-32"),
  JWT_EXPIRES_IN: z.string().default("15m"),
  REFRESH_TOKEN_DAYS: z.coerce.number().int().positive().default(7),
  CLIENT_URL: z.string().url().default("http://localhost:5173"),
  COOKIE_SECURE: z.string().default(process.env.NODE_ENV === "production" ? "true" : "false").transform((value) => value === "true"),
  SMTP_HOST: z.string().default("127.0.0.1"),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_SECURE: z.string().default("false").transform((value) => value === "true"),
  SMTP_USER: z.string().default(""),
  SMTP_PASS: z.string().default(""),
  SMTP_FROM: z.string().default("STOCKERP <no-reply@stockerp.local>"),
  ALLOW_OVER_RECEIPT: z.string().default("false").transform((value) => value === "true"),
  DEFAULT_VAT_RATE: z.coerce.number().min(0).max(100).default(19),
});

export const env = schema.parse(process.env);
if (env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET must be explicitly configured in production.");
}
