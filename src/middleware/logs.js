import { ActivityLog, ErrorLog } from "../models/admin.model.js";

// ne jamais enregistrer un token présent dans l'URL
const safePath = (req) => req.originalUrl.split("?")[0].replace(/(\/accept\/)[^/]+/, "$1***");

// journalise les actions réussies des utilisateurs connectés
export function activityLogger(req, res, next) {
  const path = safePath(req);
  res.on("finish", () => {
    if (!req.user || req.method === "GET" || res.statusCode >= 400) return;
    ActivityLog.create({
      actorId: req.user._id,
      companyId: req.user.companyId ?? null,
      method: req.method,
      path,
      status: res.statusCode,
    }).catch((err) => console.error("Activity log failed:", err.message));
  });
  next();
}

export function errorLogger(err, req, res, next) {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) {
    ErrorLog.create({
      message: String(err.message).slice(0, 500),
      stack: String(err.stack || "").slice(0, 4000),
      method: req.method,
      path: safePath(req),
      userId: req.user?._id,
    }).catch((e) => console.error("Error log failed:", e.message));
  }
  next(err);
}
