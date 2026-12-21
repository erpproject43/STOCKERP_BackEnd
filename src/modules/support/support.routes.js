// Côté entreprise : créer et suivre ses demandes de support
import { Router } from "express";
import { z } from "zod";
import { authenticate, authorize } from "../../middleware/auth.js";
import { SupportTicket } from "../../models/admin.model.js";
import { handle, moduleErrors, paginate } from "../admin/http.js";

const router = Router();
router.use(authenticate, authorize("Manager", "Accountant", "Sales", "Warehouse", "Purchase"));

router.post("/", handle(async (req, res) => {
  const data = z.object({
    subject: z.string().trim().min(3).max(200),
    message: z.string().trim().min(3).max(5000),
  }).strict().parse(req.body);
  res.status(201).json(await SupportTicket.create({ ...data, companyId: req.user.companyId, createdBy: req.user._id }));
}));

router.get("/", handle(async (req, res) => {
  const filter = { companyId: req.user.companyId };
  if (req.user.role !== "Manager") filter.createdBy = req.user._id;
  res.json(await paginate(SupportTicket, filter, req));
}));

router.use(moduleErrors);
export default router;
