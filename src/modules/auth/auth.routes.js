import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import mongoose from "mongoose";
import * as auth from "./auth.service.js";
import { authenticate, authorize } from "../../middleware/auth.js";

const router = Router();
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
const handle = (fn) => (req, res, next) => fn(req, res).catch(next);
const body = (req) => req.body ?? {};
const canInvite = [authenticate, authorize("Admin", "Manager")];
const validId = (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw auth.httpError(404, "Invitation introuvable");
  return req.params.id;
};

router.post("/login", limiter, handle(async (req, res) => res.json(await auth.login(body(req)))));
router.post("/refresh", handle(async (req, res) => res.json(await auth.refresh(body(req)))));
router.post("/logout", authenticate, handle(async (req, res) => {
  await auth.logout(req.user._id);
  res.status(204).end();
}));
router.get("/me", authenticate, (req, res) => {
  const { _id: id, name, email, role, companyId } = req.user;
  res.json({ id, name, email, role, companyId });
});

router.post("/forgot-password", limiter, handle(async (req, res) => {
  await auth.forgotPassword(body(req));
  res.json({ message: "Si ce compte existe, un email a été envoyé" });
}));
router.post("/reset-password", limiter, handle(async (req, res) => {
  await auth.resetPassword(body(req));
  res.status(204).end();
}));

router.post("/invitations", canInvite, handle(async (req, res) =>
  res.status(201).json(await auth.invite(req.user, body(req)))));
router.get("/invitations", canInvite, handle(async (req, res) =>
  res.json(await auth.listInvitations(req.user, req.query))));
router.post("/invitations/:id/resend", canInvite, handle(async (req, res) => {
  await auth.resendInvitation(req.user, validId(req));
  res.status(204).end();
}));
router.delete("/invitations/:id", canInvite, handle(async (req, res) => {
  await auth.revokeInvitation(req.user, validId(req));
  res.status(204).end();
}));

// Routes publiques (lien reçu par email)
router.get("/invitations/accept/:token", limiter, handle(async (req, res) =>
  res.json(await auth.checkInvitation(req.params.token))));
router.post("/invitations/accept/:token", limiter, handle(async (req, res) =>
  res.status(201).json(await auth.acceptInvitation(req.params.token, body(req)))));

router.use((err, req, res, next) => {
  if (!err.status) return next(err);
  res.status(err.status).json({ message: err.message });
});

export default router;
