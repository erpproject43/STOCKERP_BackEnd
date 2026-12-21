// A. Utilisateurs (création : POST /auth/invitations)
import mongoose from "mongoose";
import { Router } from "express";
import { z } from "zod";
import { User, Warehouse } from "../../models/index.js";
import { ActivityLog } from "../../models/admin.model.js";
import { forgotPassword } from "../auth/auth.service.js";
import { handle, httpError, id, paginate } from "../admin/http.js";
import { found, own, paramId, search, text } from "./common.js";

const router = Router();
const ROLES = ["Accountant", "Sales", "Warehouse", "Purchase"];
const fields = "name email phone role active createdAt warehouseIds";
// le Manager ne modifie que ses employés
const employee = (req) => own(req, { _id: paramId(req), role: { $in: ROLES } });
const closeSessions = { $inc: { tokenVersion: 1 }, $unset: { refreshTokenHash: 1, refreshTokenExpiresAt: 1 } };

router.patch("/warehouses/:id/employees", handle(async (req, res) => {
  const { employeeIds, assigned } = z.object({
    employeeIds: z.array(id).min(1).max(100),
    assigned: z.boolean(),
  }).strict().parse(req.body);
  if (new Set(employeeIds).size !== employeeIds.length) {
    throw httpError(400, "Un employé ne peut être affecté qu'une seule fois");
  }

  const session = await mongoose.startSession();
  let updatedCount = 0;
  try {
    await session.withTransaction(async () => {
      const warehouse = found(await Warehouse.findOne(own(req, { _id: paramId(req) })).session(session));
      if (assigned && !warehouse.active) throw httpError(409, "Un entrepôt inactif ne peut pas recevoir d'affectations");
      const employeeFilter = own(req, {
        _id: { $in: employeeIds },
        role: "Warehouse",
        ...(assigned && { active: true }),
      });
      if (await User.countDocuments(employeeFilter).session(session) !== employeeIds.length) {
        throw httpError(400, "Un ou plusieurs employés sont invalides ou inactifs");
      }
      const result = await User.updateMany(
        employeeFilter,
        assigned ? { $addToSet: { warehouseIds: warehouse._id } } : { $pull: { warehouseIds: warehouse._id } },
        { session },
      );
      updatedCount = result.modifiedCount;
    });
  } finally {
    await session.endSession();
  }
  res.json({ employeeIds, assigned, updatedCount });
}));

router.get("/", handle(async (req, res) => {
  const q = z.object({
    role: z.enum(["Manager", ...ROLES]).optional(),
    active: z.enum(["true", "false"]).optional(),
    search: text(100).optional(),
    warehouseId: id.optional(),
  }).parse(req.query);
  const result = await paginate(User, own(req, {
    ...(q.role && { role: q.role }),
    ...(q.active && { active: q.active === "true" }),
    ...(q.search && search(q.search, ["name", "email"])),
    ...(q.warehouseId && { warehouseIds: q.warehouseId }),
  }), req, { path: "warehouseIds", select: "name code" });
  res.json(result);
}));

router.get("/:id", handle(async (req, res) => {
  res.json(found(await User.findOne(own(req, { _id: paramId(req) })).select(fields).populate("warehouseIds", "name code")));
}));

router.patch("/:id", handle(async (req, res) => {
  const data = z.object({
    name: text(120).min(1).optional(),
    phone: text(30).optional(),
    role: z.enum(ROLES).optional(),
    warehouseIds: z.array(id).max(100).optional(),
  }).strict().parse(req.body);
  if (data.warehouseIds && new Set(data.warehouseIds).size !== data.warehouseIds.length) {
    throw httpError(400, "Un entrepôt ne peut être affecté qu'une seule fois");
  }
  const current = found(await User.findOne(employee(req)));
  const role = data.role || current.role;
  if (data.warehouseIds?.length && role !== "Warehouse") {
    throw httpError(400, "Seul un employé Warehouse peut être affecté à un entrepôt");
  }
  if (data.warehouseIds?.length && !current.active) {
    throw httpError(409, "Un employé inactif ne peut pas être affecté à un entrepôt");
  }
  if (data.warehouseIds?.length) {
    const count = await Warehouse.countDocuments(own(req, { _id: { $in: data.warehouseIds }, active: true }));
    if (count !== data.warehouseIds.length) throw httpError(400, "Un ou plusieurs entrepôts sont invalides");
  }
  if (data.role && data.role !== "Warehouse") data.warehouseIds = [];
  res.json(found(await User.findOneAndUpdate(employee(req), data, { new: true, runValidators: true })
    .select(fields).populate("warehouseIds", "name code")));
}));

router.patch("/:id/status", handle(async (req, res) => {
  const { active } = z.object({ active: z.boolean() }).parse(req.body);
  const update = {
    $set: { active, ...(!active && { warehouseIds: [] }) },
    ...(!active ? closeSessions : {}),
  };
  res.json(found(await User.findOneAndUpdate(employee(req), update, { new: true }).select(fields)
    .populate("warehouseIds", "name code")));
}));

router.post("/:id/reset-access", handle(async (req, res) => {
  const user = found(await User.findOne(employee(req)));
  if (!user.active) throw httpError(409, "Activez d'abord ce compte");
  await User.updateOne({ _id: user._id }, closeSessions);
  await forgotPassword({ email: user.email });
  res.status(204).end();
}));

router.get("/:id/activity", handle(async (req, res) => {
  const user = found(await User.findOne(own(req, { _id: paramId(req) })));
  res.json(await paginate(ActivityLog, own(req, { actorId: user._id }), req));
}));

export default router;
