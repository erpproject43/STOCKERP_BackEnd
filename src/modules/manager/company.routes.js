// F. Paramètres de l'entreprise
import { Router } from "express";
import { z } from "zod";
import { Company, CompanySettings } from "../../models/index.js";
import { handle } from "../admin/http.js";
import { found, own, text } from "./common.js";

const router = Router();

router.get("/", handle(async (req, res) => {
  const [company, settings] = await Promise.all([
    Company.findById(req.user.companyId),
    CompanySettings.findOne(own(req)),
  ]);
  res.json({ company: found(company), settings });
}));

// le statut active/suspended reste réservé au Super Admin
router.patch("/", handle(async (req, res) => {
  const data = z.object({
    name: text().min(1).optional(),
    logoUrl: z.string().url().max(500).optional(),
    taxId: text(60).optional(),
    address: text(300).optional(),
    phone: text(30).optional(),
    financeEmail: z.string().email().optional(),
  }).strict().parse(req.body);
  res.json(found(await Company.findByIdAndUpdate(req.user.companyId, data, { new: true, runValidators: true })));
}));

router.patch("/settings", handle(async (req, res) => {
  const data = z.object({
    currency: z.literal("TND").optional(),
    vatRate: z.number().min(0).max(100).optional(),
    invoicePrefix: text(20).min(1).optional(),
    purchasePrefix: text(20).min(1).optional(),
    allowOverReceipt: z.boolean().optional(),
  }).strict().parse(req.body);
  res.json(await CompanySettings.findOneAndUpdate(own(req), data, { new: true, upsert: true, runValidators: true }));
}));

export default router;
