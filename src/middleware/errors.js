import { ZodError } from "zod";
import { ApiError } from "../utils/errors.js";

export function notFound(req, res, next) {
  next(new ApiError(404, "NOT_FOUND", `No API route matches ${req.method} ${req.path}.`));
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  let status = error.status || 500;
  let code = error.code || "INTERNAL_ERROR";
  let message = status === 500 ? "An unexpected server error occurred." : error.message;
  let details = error.details;

  if (error instanceof ZodError) {
    status = 400;
    code = "VALIDATION_ERROR";
    message = "Request validation failed.";
    details = error.issues.map(({ path, message: issueMessage }) => ({ path: path.join("."), message: issueMessage }));
  } else if (error.name === "ValidationError") {
    status = 400;
    code = "VALIDATION_ERROR";
    message = "The submitted data is invalid.";
    details = Object.values(error.errors).map(({ path, message: issueMessage }) => ({ path, message: issueMessage }));
  } else if (error.code === 11000) {
    status = 409;
    code = "DUPLICATE_RECORD";
    message = "A record with the same unique value already exists.";
  } else if (error.name === "CastError") {
    status = 400;
    code = "INVALID_IDENTIFIER";
    message = "A supplied identifier is invalid.";
  } else if (error.code === 20 || /Transaction numbers are only allowed|replica set member or mongos/i.test(error.message || "")) {
    status = 503;
    code = "TRANSACTIONS_REQUIRED";
    message = "This workflow requires MongoDB transactions. Use a replica-set or sharded MongoDB deployment.";
  }

  if (status >= 500) console.error("Unhandled API error:", error);
  res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });
}
