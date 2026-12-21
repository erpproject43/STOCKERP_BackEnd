import { Router } from "express";
import { z } from "zod";
import { authenticate, authorize } from "../../middleware/auth.js";
import { Company, User } from "../../models/index.js";
import {
  ActivityLog, ErrorLog, FEATURES, Plan, Subscription, SubscriptionPayment, SupportTicket,
} from "../../models/admin.model.js";
import { forgotPassword } from "../auth/auth.service.js";
import { handle, httpError, id, moduleErrors, paginate } from "./http.js";

const router = Router();
router.use(authenticate, authorize("Admin"));

const found = (doc) => {
  if (!doc) throw httpError(404, "Élément introuvable");
  return doc;
};
const paramId = (req) => id.parse(req.params.id);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------- A. Entreprises ----------
router.get("/companies", handle(async (req, res) => {
  const q = z.object({ status: z.enum(["active", "suspended"]).optional(), search: z.string().max(100).optional() }).parse(req.query);
  const filter = {};
  if (q.status) filter.status = q.status;
  if (q.search) filter.name = { $regex: escapeRegex(q.search), $options: "i" };
  res.json(await paginate(Company, filter, req));
}));

router.get("/companies/:id", handle(async (req, res) => {
  const companyId = paramId(req);
  const [company, managers, userCount, subscription] = await Promise.all([
    Company.findById(companyId),
    User.find({ companyId, role: "Manager" }).select("name email phone active createdAt"),
    User.countDocuments({ companyId }),
    Subscription.findOne({ companyId, status: "active" }).populate("planId", "name"),
  ]);
  res.json({ company: found(company), managers, userCount, subscription });
}));

// activer / suspendre : les utilisateurs d'une entreprise suspendue sont bloqués
router.patch("/companies/:id/status", handle(async (req, res) => {
  const { status } = z.object({ status: z.enum(["active", "suspended"]) }).parse(req.body);
  res.json(found(await Company.findByIdAndUpdate(paramId(req), { status }, { new: true })));
}));

// ---------- B. Managers (invitation : POST /auth/invitations) ----------
const managerFields = "name email phone active companyId createdAt";
const findManager = (req) => ({ _id: paramId(req), role: "Manager" });

router.get("/managers", handle(async (req, res) => {
  const result = await paginate(User, { role: "Manager" }, req, { path: "companyId", select: "name status" });
  res.json(result);
}));

router.patch("/managers/:id", handle(async (req, res) => {
  const data = z.object({
    name: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().max(30).optional(),
  }).strict().parse(req.body);
  res.json(found(await User.findOneAndUpdate(findManager(req), data, { new: true }).select(managerFields)));
}));

router.patch("/managers/:id/status", handle(async (req, res) => {
  const { active } = z.object({ active: z.boolean() }).parse(req.body);
  const update = active ? { active } : {
    active,
    $inc: { tokenVersion: 1 },
    $unset: { refreshTokenHash: 1, refreshTokenExpiresAt: 1 },
  };
  res.json(found(await User.findOneAndUpdate(findManager(req), update, { new: true }).select(managerFields)));
}));

// envoie un lien de réinitialisation et ferme les sessions
router.post("/managers/:id/reset-access", handle(async (req, res) => {
  const manager = found(await User.findOne(findManager(req)));
  if (!manager.active) throw httpError(409, "Activez d'abord ce compte");
  await User.updateOne({ _id: manager._id }, {
    $inc: { tokenVersion: 1 },
    $unset: { refreshTokenHash: 1, refreshTokenExpiresAt: 1 },
  });
  await forgotPassword({ email: manager.email });
  res.status(204).end();
}));

// ---------- C. Abonnements ----------
const planSchema = z.object({
  name: z.string().trim().min(1).max(60),
  priceMonthlyMillis: z.number().int().min(0),
  priceYearlyMillis: z.number().int().min(0),
  features: z.array(z.enum(FEATURES)),
  maxUsers: z.number().int().min(1).nullable().optional(),
  maxWarehouses: z.number().int().min(1).nullable().optional(),
  active: z.boolean().optional(),
}).strict();

router.get("/plans", handle(async (req, res) => res.json(await Plan.find().sort({ priceMonthlyMillis: 1 }))));
router.post("/plans", handle(async (req, res) => res.status(201).json(await Plan.create(planSchema.parse(req.body)))));
router.patch("/plans/:id", handle(async (req, res) => {
  const data = planSchema.partial().parse(req.body);
  res.json(found(await Plan.findByIdAndUpdate(paramId(req), data, { new: true, runValidators: true })));
}));

router.get("/subscriptions", handle(async (req, res) => {
  const { state } = z.object({ state: z.enum(["active", "expired", "cancelled"]).optional() }).parse(req.query);
  const now = new Date();
  const filter = {
    active: { status: "active", endsAt: { $gt: now } },
    expired: { status: "active", endsAt: { $lte: now } },
    cancelled: { status: "cancelled" },
  }[state] ?? {};
  res.json(await paginate(Subscription, filter, req, [
    { path: "companyId", select: "name" },
    { path: "planId", select: "name" },
  ]));
}));

// remplace l'abonnement courant de l'entreprise
router.post("/subscriptions", handle(async (req, res) => {
  const data = z.object({
    companyId: id,
    planId: id,
    cycle: z.enum(["monthly", "yearly"]),
    startsAt: z.coerce.date().optional(),
  }).strict().parse(req.body);
  found(await Company.exists({ _id: data.companyId }));
  const plan = found(await Plan.findOne({ _id: data.planId, active: true }));
  const startsAt = data.startsAt ?? new Date();
  const endsAt = new Date(startsAt);
  endsAt.setMonth(endsAt.getMonth() + (data.cycle === "yearly" ? 12 : 1));
  await Subscription.updateMany({ companyId: data.companyId, status: "active" }, { status: "cancelled" });
  res.status(201).json(await Subscription.create({
    ...data, startsAt, endsAt,
    priceMillis: data.cycle === "yearly" ? plan.priceYearlyMillis : plan.priceMonthlyMillis,
  }));
}));

router.patch("/subscriptions/:id/cancel", handle(async (req, res) => {
  res.json(found(await Subscription.findByIdAndUpdate(paramId(req), { status: "cancelled" }, { new: true })));
}));

router.get("/payments", handle(async (req, res) => {
  res.json(await paginate(SubscriptionPayment, {}, req, { path: "companyId", select: "name" }));
}));

router.post("/subscriptions/:id/payments", handle(async (req, res) => {
  const data = z.object({
    amountMillis: z.number().int().min(1),
    method: z.enum(["cash", "bank_transfer", "cheque"]),
    reference: z.string().trim().max(100).optional(),
    paidAt: z.coerce.date().optional(),
  }).strict().parse(req.body);
  const subscription = found(await Subscription.findById(paramId(req)));
  res.status(201).json(await SubscriptionPayment.create({
    ...data,
    subscriptionId: subscription._id,
    companyId: subscription.companyId,
    recordedBy: req.user._id,
  }));
}));

// ---------- D. Supervision ----------
router.get("/stats", handle(async (req, res) => {
  const now = new Date();
  const [companies, suspended, users, activeUsers, activeSubscriptions, expiredSubscriptions, openTickets, revenue] = await Promise.all([
    Company.countDocuments(),
    Company.countDocuments({ status: "suspended" }),
    User.countDocuments({ role: { $ne: "Admin" } }),
    User.countDocuments({ role: { $ne: "Admin" }, active: true }),
    Subscription.countDocuments({ status: "active", endsAt: { $gt: now } }),
    Subscription.countDocuments({ status: "active", endsAt: { $lte: now } }),
    SupportTicket.countDocuments({ status: { $ne: "closed" } }),
    SubscriptionPayment.aggregate([{ $group: { _id: null, total: { $sum: "$amountMillis" } } }]),
  ]);
  res.json({
    companies: { total: companies, active: companies - suspended, suspended },
    users: { total: users, active: activeUsers },
    subscriptions: { active: activeSubscriptions, expired: expiredSubscriptions },
    openTickets,
    revenueMillis: revenue[0]?.total ?? 0,
  });
}));

router.get("/activity-logs", handle(async (req, res) => {
  res.json(await paginate(ActivityLog, {}, req, { path: "actorId", select: "name email role" }));
}));
router.get("/error-logs", handle(async (req, res) => res.json(await paginate(ErrorLog, {}, req))));

router.get("/support-tickets", handle(async (req, res) => {
  const { status } = z.object({ status: z.enum(["open", "in_progress", "closed"]).optional() }).parse(req.query);
  res.json(await paginate(SupportTicket, status ? { status } : {}, req, [
    { path: "companyId", select: "name" },
    { path: "createdBy", select: "name email" },
  ]));
}));
router.patch("/support-tickets/:id", handle(async (req, res) => {
  const data = z.object({
    status: z.enum(["open", "in_progress", "closed"]).optional(),
    reply: z.string().trim().max(5000).optional(),
  }).strict().parse(req.body);
  res.json(found(await SupportTicket.findByIdAndUpdate(paramId(req), data, { new: true })));
}));

router.use(moduleErrors);
export default router;
