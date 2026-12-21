// B. Produits, C. Catégories, entrepôts
import { Router } from "express";
import { z } from "zod";
import { Category, Product, StockMovement, Warehouse } from "../../models/index.js";
import { handle, httpError, id, paginate } from "../admin/http.js";
import { amount, assertOwned, found, own, paramId, search, text } from "./common.js";

const router = Router();
const query = z.object({ search: text(100).optional(), active: z.enum(["true", "false"]).optional(), categoryId: id.optional() });
const listFilter = (req, fields) => {
  const q = query.parse(req.query);
  return own(req, {
    ...(q.search && search(q.search, fields)),
    ...(q.active && { active: q.active === "true" }),
    ...(q.categoryId && { categoryId: q.categoryId }),
  });
};
const update = (Model, req, data) =>
  Model.findOneAndUpdate(own(req, { _id: paramId(req) }), data, { new: true, runValidators: true });

// ---------- Produits ----------
const productSchema = z.object({
  name: text().min(1),
  sku: text(60).min(1).transform((v) => v.toUpperCase()),
  description: text(2000).optional(),
  barcode: text(60).optional(),
  imageUrl: z.string().url().max(500).optional(),
  categoryId: id,
  purchaseCostMillis: amount.optional(),
  sellingPriceMillis: amount,
  minimum: z.number().min(0).optional(),
  unit: text(20).optional(),
  active: z.boolean().optional(),
}).strict();

router.get("/products", handle(async (req, res) => {
  res.json(await paginate(Product, listFilter(req, ["name", "sku", "barcode"]), req, { path: "categoryId", select: "name" }));
}));
router.get("/products/:id", handle(async (req, res) => {
  res.json(found(await Product.findOne(own(req, { _id: paramId(req) })).populate("categoryId", "name")));
}));
router.post("/products", handle(async (req, res) => {
  const data = productSchema.parse(req.body);
  await assertOwned(Category, req, data.categoryId);
  res.status(201).json(await Product.create(own(req, data)));
}));
router.patch("/products/:id", handle(async (req, res) => {
  const data = productSchema.partial().parse(req.body);
  if (data.categoryId) await assertOwned(Category, req, data.categoryId);
  res.json(found(await update(Product, req, data)));
}));
router.get("/products/:id/history", handle(async (req, res) => {
  const filter = own(req, { productId: paramId(req) });
  res.json(await paginate(StockMovement, filter, req, [
    { path: "warehouseId", select: "name" },
    { path: "actorId", select: "name" },
  ]));
}));

// ---------- Catégories ----------
const categorySchema = z.object({
  name: text().min(1),
  code: text(30).min(1).transform((v) => v.toUpperCase()),
  description: text(1000).optional(),
  parentId: id.nullable().optional(),
  active: z.boolean().optional(),
}).strict();

// empêche une catégorie d'être son propre ancêtre
async function checkParent(req, parentId, selfId) {
  const seen = new Set();
  for (let current = parentId; current;) {
    if (String(current) === selfId || seen.has(String(current))) throw httpError(400, "Catégorie parente invalide");
    seen.add(String(current));
    const parent = await Category.findOne(own(req, { _id: current })).select("parentId");
    if (!parent) throw httpError(400, "Catégorie parente introuvable");
    current = parent.parentId;
  }
}

router.get("/categories", handle(async (req, res) => {
  res.json(await paginate(Category, listFilter(req, ["name", "code"]), req, { path: "parentId", select: "name" }));
}));
router.post("/categories", handle(async (req, res) => {
  const data = categorySchema.parse(req.body);
  if (data.parentId) await checkParent(req, data.parentId);
  res.status(201).json(await Category.create(own(req, data)));
}));
router.patch("/categories/:id", handle(async (req, res) => {
  const data = categorySchema.partial().parse(req.body);
  if (data.parentId) await checkParent(req, data.parentId, paramId(req));
  res.json(found(await update(Category, req, data)));
}));
router.get("/categories/:id/products", handle(async (req, res) => {
  res.json(await paginate(Product, own(req, { categoryId: paramId(req) }), req));
}));

// ---------- Entrepôts ----------
const warehouseSchema = z.object({
  name: text().min(1),
  code: text(30).optional(),
  city: text(80).optional(),
  manager: text(120).optional(),
  capacity: z.number().min(0).optional(),
  active: z.boolean().optional(),
}).strict();

router.get("/warehouses", handle(async (req, res) => {
  res.json(await paginate(Warehouse, listFilter(req, ["name", "code", "city"]), req));
}));
router.post("/warehouses", handle(async (req, res) => {
  res.status(201).json(await Warehouse.create(own(req, warehouseSchema.parse(req.body))));
}));
router.patch("/warehouses/:id", handle(async (req, res) => {
  res.json(found(await update(Warehouse, req, warehouseSchema.partial().parse(req.body))));
}));

export default router;
