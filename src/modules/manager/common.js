import { z } from "zod";
import { httpError, id } from "../admin/http.js";

export const found = (doc) => {
  if (!doc) throw httpError(404, "Élément introuvable");
  return doc;
};
export const paramId = (req) => id.parse(req.params.id);
export const own = (req, extra = {}) => ({ ...extra, companyId: req.user.companyId });
export const text = (max = 160) => z.string().trim().max(max);
export const amount = z.number().int().min(0); // millimes
export const search = (value, fields) => {
  const regex = { $regex: value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  return { $or: fields.map((field) => ({ [field]: regex })) };
};
// vérifie qu'une référence appartient à l'entreprise
export async function assertOwned(Model, req, docId) {
  if (!(await Model.exists(own(req, { _id: docId })))) throw httpError(400, `Référence invalide : ${Model.modelName}`);
}
