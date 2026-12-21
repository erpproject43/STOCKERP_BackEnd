import { z } from "zod";

export const httpError = (status, message) => Object.assign(new Error(message), { status });
export const handle = (fn) => (req, res, next) => fn(req, res).catch(next);
export const id = z.string().regex(/^[a-f\d]{24}$/i, "Identifiant invalide");

const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export async function paginate(model, filter, req, populate = []) {
  const { page, limit } = pageSchema.parse(req.query);
  const [items, total] = await Promise.all([
    model.find(filter).populate(populate).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    model.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

export function moduleErrors(err, req, res, next) {
  if (err instanceof z.ZodError) {
    const details = err.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    return res.status(400).json({ message: "Données invalides", details });
  }
  if (err.code === 11000) return res.status(409).json({ message: "Cet élément existe déjà" });
  if (err.status) return res.status(err.status).json({ message: err.message });
  next(err);
}
