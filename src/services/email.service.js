import nodemailer from "nodemailer";
import { env } from "../config/environment.js";
import { EmailOutbox } from "../models/index.js";

const transport = nodemailer.createTransport({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  secure: env.SMTP_SECURE,
  ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } } : {}),
});

export async function sendEmail({ to, subject, text, html }) {
  const result = await transport.sendMail({
    from: env.SMTP_FROM, to, subject, text, html,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  if (env.NODE_ENV !== "production" && result.messageId) {
    console.info(`Development email queued: ${result.messageId}`);
  }
  return result;
}

export async function sendVerificationEmail(to, code) {
  await sendEmail({
    to,
    subject: "Verify your STOCKERP account",
    text: `Your STOCKERP verification code is ${code}. It expires in 15 minutes.`,
  });
}

export async function sendPasswordResetEmail(to, token) {
  const link = `${env.CLIENT_URL}/reset-password?token=${encodeURIComponent(token)}&email=${encodeURIComponent(to)}`;
  await sendEmail({
    to,
    subject: "Reset your STOCKERP password",
    text: `Use this link to reset your password. It expires in 30 minutes: ${link}`,
  });
}

export async function processEmailOutboxBatch(batchSize = 10) {
  let processed = 0;
  for (let index = 0; index < batchSize; index += 1) {
    const message = await EmailOutbox.findOneAndUpdate(
      { status: "pending", attempts: { $lt: 5 }, nextAttemptAt: { $lte: new Date() } },
      { $set: { status: "sending" }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, returnDocument: "after" },
    );
    if (!message) break;
    try {
      await sendEmail({ to: message.recipient, subject: message.subject, text: message.text });
      message.status = "sent";
      message.sentAt = new Date();
      message.lastError = "";
      await message.save();
    } catch (error) {
      message.lastError = String(error.message || "Email delivery failed").slice(0, 500);
      message.status = message.attempts >= 5 ? "failed" : "pending";
      message.nextAttemptAt = new Date(Date.now() + Math.min(60 * 60 * 1000, 60 * 1000 * (2 ** message.attempts)));
      await message.save();
      console.error(`Business email ${message._id} delivery failed (attempt ${message.attempts}):`, error);
    }
    processed += 1;
  }
  return processed;
}
