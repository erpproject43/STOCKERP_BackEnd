// A. Catalogue, E. Suivi du stock, F. Entrepôts (consultation)
import mongoose from "mongoose";
import { Router } from "express";
import { z } from "zod";
import { Category, Product, Stock, StockMovement, Warehouse } from "../../models/index.js";
import { handle, httpError, id, paginate } from "../admin/http.js";
import { found, own, paramId, search, text } from "../manager/common.js";
import { assertWarehouseAccess, listStockLevels, movement, newReference, warehouseFilter, withoutPrices } from "./common.js";

const router = Router();
// les prix ne sont pas exposés au magasinier
const productFields = "name sku barcode unit minimum categoryId active description imageUrl";
const refs = [
  { path: "productId", select: "name sku barcode unit minimum categoryId", populate: { path: "categoryId", select: "name" } },
  { path: "warehouseId", select: "name" },
];

router.get("/products", handle(async (req, res) => {
  const q = z.object({ search: text(100).optional(), categoryId: id.optional() }).parse(req.query);
  const filter = own(req, {
    active: true,
    ...(q.categoryId && { categoryId: q.categoryId }),
    ...(q.search && search(q.search, ["name", "sku", "barcode"])),
  });
  const result = await paginate(Product, filter, req, { path: "categoryId", select: "name" });
  const stocks = await Stock.find(warehouseFilter(req, { productId: { $in: result.items.map((p) => p._id) } }));
  result.items = result.items.map((product) => {
    const mine = stocks.filter((s) => String(s.productId) === String(product._id));
    const { purchaseCostMillis, sellingPriceMillis, ...data } = product.toObject();
    return { ...data, available: mine.reduce((sum, s) => sum + s.onHand - s.reserved, 0) };
  });
  res.json(result);
}));

router.get("/products/:id", handle(async (req, res) => {
  res.json(found(await Product.findOne(own(req, { _id: paramId(req) })).select(productFields)));
}));

// emplacements d'un produit : quantités par entrepôt
router.get("/products/:id/locations", handle(async (req, res) => {
  const stocks = await Stock.find(warehouseFilter(req, { productId: paramId(req) })).populate("warehouseId", "name city");
  res.json(stocks.map((s) => ({ warehouse: s.warehouseId, onHand: s.onHand, reserved: s.reserved, available: s.onHand - s.reserved })));
}));

router.get("/categories", handle(async (req, res) => {
  res.json(await paginate(Category, own(req, { active: true }), req));
}));
router.get("/warehouses", handle(async (req, res) => {
  res.json(await paginate(Warehouse, warehouseFilter(req, { active: true }, ["_id"]), req));
}));

router.get("/stock", handle(async (req, res) => {
  res.json(withoutPrices(await listStockLevels(req)));
}));
router.get("/reservations", handle(async (req, res) => {
  const filter = warehouseFilter(req, z.object({ productId: id.optional(), warehouseId: id.optional() }).parse(req.query));
  const result = await paginate(Stock, { ...filter, reserved: { $gt: 0 } }, req, refs);
  res.json(withoutPrices({ ...result, items: result.items.map((stock) => ({
    ...stock.toObject(),
    available: stock.onHand - stock.reserved,
  })) }));
}));

router.post("/stock/opening", handle(async (req, res) => {
  const data = z.object({
    productId: id,
    warehouseId: id,
    quantity: z.number().finite().positive().max(1_000_000_000),
    reason: text(500).min(3),
  }).strict().parse(req.body);
  const warehouse = found(await Warehouse.findOne(own(req, { _id: data.warehouseId, active: true })));
  assertWarehouseAccess(req, warehouse._id);
  found(await Product.findOne(own(req, { _id: data.productId, active: true })));

  const session = await mongoose.startSession();
  let stock;
  let stockMovement;
  try {
    await session.withTransaction(async () => {
      const key = own(req, { productId: data.productId, warehouseId: warehouse._id });
      if (await Stock.exists(key).session(session)) {
        throw httpError(409, "Initial stock has already been registered for this product and warehouse");
      }
      [stock] = await Stock.create([{
        ...key,
        onHand: data.quantity,
        reserved: 0,
      }], { session });
      const { _id, reference } = newReference("OPEN");
      [stockMovement] = await StockMovement.create([movement(req, {
        _id,
        reference,
        productId: data.productId,
        warehouseId: warehouse._id,
        quantity: data.quantity,
        type: "opening",
        sourceType: "OpeningStock",
        sourceId: _id,
        note: data.reason,
      })], { session });
    });
  } finally {
    await session.endSession();
  }
  res.status(201).json({
    stock: { ...stock.toObject(), available: stock.onHand - stock.reserved },
    movement: stockMovement,
  });
}));

router.get("/stock/alerts", handle(async (req, res) => {
  const stockConditions = [
    { $eq: ["$productId", "$$productId"] },
    { $eq: ["$companyId", req.user.companyId] },
  ];
  if (req.user.role === "Warehouse") stockConditions.push({ $in: ["$warehouseId", req.warehouseIds || []] });
  const items = await Product.aggregate([
    { $match: own(req, { active: true }) },
    { $lookup: {
      from: Stock.collection.name,
      let: { productId: "$_id" },
      pipeline: [{ $match: { $expr: { $and: stockConditions } } }],
      as: "stocks",
    } },
    { $project: { name: 1, sku: 1, minimum: 1, available: { $subtract: [{ $sum: "$stocks.onHand" }, { $sum: "$stocks.reserved" }] } } },
    { $match: { $expr: { $or: [{ $lte: ["$available", 0] }, { $lte: ["$available", "$minimum"] }] } } },
    { $sort: { available: 1 } },
  ]);
  res.json({ outOfStock: items.filter((p) => p.available <= 0), lowStock: items.filter((p) => p.available > 0) });
}));

// entrées (direction=in) et sorties (direction=out)
router.get("/movements", handle(async (req, res) => {
  const q = z.object({
    productId: id.optional(),
    warehouseId: id.optional(),
    direction: z.enum(["in", "out"]).optional(),
  }).parse(req.query);
  const { direction, ...rest } = q;
  const filter = own(req, { ...rest, ...(direction && { quantity: direction === "in" ? { $gt: 0 } : { $lt: 0 } }) });
  res.json(withoutPrices(await paginate(StockMovement, warehouseFilter(req, filter), req, [...refs, { path: "actorId", select: "name" }])));
}));

export default router;
