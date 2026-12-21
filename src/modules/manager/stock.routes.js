// D. Supervision du stock et validation des ajustements
import { Router } from "express";
import { z } from "zod";
import { Product, Stock, StockMovement, Warehouse } from "../../models/index.js";
import { StockAdjustment } from "../../models/adjustment.model.js";
import { handle, httpError, id, paginate } from "../admin/http.js";
import { assertOwned, found, own, paramId } from "./common.js";
import { listStockLevels } from "../warehouse/common.js";

const router = Router();
const refs = [
  { path: "productId", select: "name sku minimum unit categoryId", populate: { path: "categoryId", select: "name" } },
  { path: "warehouseId", select: "name" },
];
const filters = (req) => {
  const q = z.object({ productId: id.optional(), warehouseId: id.optional() }).parse(req.query);
  return own(req, q);
};

// physique = onHand, réservé = reserved, disponible = onHand - reserved
router.get("/stock", handle(async (req, res) => {
  res.json(await listStockLevels(req));
}));

// produits actifs en rupture (disponible <= 0) ou sous le seuil minimum
router.get("/stock/alerts", handle(async (req, res) => {
  const items = await Product.aggregate([
    { $match: own(req, { active: true }) },
    { $lookup: {
      from: Stock.collection.name,
      let: { productId: "$_id" },
      pipeline: [{ $match: { $expr: { $and: [
        { $eq: ["$productId", "$$productId"] },
        { $eq: ["$companyId", req.user.companyId] },
      ] } } }],
      as: "stocks",
    } },
    { $project: { name: 1, sku: 1, minimum: 1, available: { $subtract: [{ $sum: "$stocks.onHand" }, { $sum: "$stocks.reserved" }] } } },
    { $match: { $expr: { $or: [{ $lte: ["$available", 0] }, { $lte: ["$available", "$minimum"] }] } } },
    { $sort: { available: 1 } },
  ]);
  res.json({
    outOfStock: items.filter((p) => p.available <= 0),
    lowStock: items.filter((p) => p.available > 0),
  });
}));

router.get("/movements", handle(async (req, res) => {
  res.json(await paginate(StockMovement, filters(req), req, [...refs, { path: "actorId", select: "name" }]));
}));

router.get("/adjustments", handle(async (req, res) => {
  const { status } = z.object({ status: z.enum(["pending", "approved", "rejected"]).optional() }).parse(req.query);
  res.json(await paginate(StockAdjustment, own(req, status ? { status } : {}), req, [...refs, { path: "requestedBy", select: "name" }]));
}));

router.post("/adjustments", handle(async (req, res) => {
  const data = z.object({
    productId: id,
    warehouseId: id,
    quantity: z.number().refine((n) => n !== 0, "L'écart ne peut pas être nul"),
    reason: z.string().trim().min(3).max(500),
  }).strict().parse(req.body);
  await assertOwned(Product, req, data.productId);
  await assertOwned(Warehouse, req, data.warehouseId);
  res.status(201).json(await StockAdjustment.create(own(req, { ...data, requestedBy: req.user._id })));
}));

router.post("/adjustments/:id/approve", handle(async (req, res) => {
  // réservation atomique : un ajustement ne peut être appliqué qu'une fois
  const adjustment = found(await StockAdjustment.findOneAndUpdate(
    own(req, { _id: paramId(req), status: "pending" }),
    { status: "approved", reviewedBy: req.user._id, reviewedAt: new Date() },
    { new: true },
  ));
  const key = own(req, { productId: adjustment.productId, warehouseId: adjustment.warehouseId });
  let applied = false;
  try {
    if (adjustment.quantity > 0) {
      await Stock.updateOne(key, { $inc: { onHand: adjustment.quantity } }, { upsert: true });
    } else {
      // le stock physique ne descend jamais sous la quantité réservée
      const result = await Stock.updateOne(
        { ...key, $expr: { $gte: [{ $add: ["$onHand", adjustment.quantity] }, "$reserved"] } },
        { $inc: { onHand: adjustment.quantity } },
      );
      if (!result.modifiedCount) throw httpError(409, "Stock disponible insuffisant");
    }
    applied = true;
    await StockMovement.create({
      ...key,
      reference: `ADJ-${String(adjustment._id).slice(-8).toUpperCase()}`,
      quantity: adjustment.quantity,
      type: "adjustment",
      sourceType: "StockAdjustment",
      sourceId: adjustment._id,
      note: adjustment.reason,
      actorId: req.user._id,
    });
  } catch (err) {
    if (applied) await Stock.updateOne(key, { $inc: { onHand: -adjustment.quantity } });
    await StockAdjustment.updateOne({ _id: adjustment._id }, { status: "pending", $unset: { reviewedBy: 1, reviewedAt: 1 } });
    throw err;
  }
  res.json(adjustment);
}));

router.post("/adjustments/:id/reject", handle(async (req, res) => {
  res.json(found(await StockAdjustment.findOneAndUpdate(
    own(req, { _id: paramId(req), status: "pending" }),
    { status: "rejected", reviewedBy: req.user._id, reviewedAt: new Date() },
    { new: true },
  )));
}));

export default router;
