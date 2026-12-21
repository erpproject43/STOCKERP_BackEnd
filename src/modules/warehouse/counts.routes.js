// D. Inventaires : les écarts sont soumis au Manager
import { Router } from "express";
import { z } from "zod";
import { InventoryCount, Product, Stock, Warehouse } from "../../models/index.js";
import { StockAdjustment } from "../../models/adjustment.model.js";
import { handle, httpError, id, paginate } from "../admin/http.js";
import { assertOwned, found, own, paramId } from "../manager/common.js";
import { assertWarehouseAccess, newReference, warehouseFilter } from "./common.js";

const router = Router();
const refs = [{ path: "warehouseId", select: "name" }, { path: "lines.productId", select: "name sku barcode unit" }];
const withDifferences = (count) => {
  const data = count.toObject();
  data.lines = data.lines.map((l) => ({ ...l, difference: l.counted === undefined ? null : l.counted - l.expected }));
  return data;
};

router.get("/counts", handle(async (req, res) => {
  res.json(await paginate(InventoryCount, warehouseFilter(req), req, refs[0]));
}));
router.get("/counts/:id", handle(async (req, res) => {
  res.json(withDifferences(found(await InventoryCount.findOne(warehouseFilter(req, { _id: paramId(req) })).populate(refs))));
}));

// démarre un inventaire : tout l'entrepôt, ou seulement les produits donnés
router.post("/counts", handle(async (req, res) => {
  const data = z.object({ warehouseId: id, productIds: z.array(id).min(1).optional() }).strict().parse(req.body);
  await assertOwned(Warehouse, req, data.warehouseId);
  assertWarehouseAccess(req, data.warehouseId);
  const stocks = await Stock.find(warehouseFilter(req, { warehouseId: data.warehouseId }));
  const onHand = new Map(stocks.map((s) => [String(s.productId), s.onHand]));
  const productIds = [...new Set(data.productIds ?? onHand.keys())];
  for (const productId of data.productIds ?? []) await assertOwned(Product, req, productId);
  if (!productIds.length) throw httpError(400, "Aucun produit à compter : indiquez productIds");

  const count = await InventoryCount.create(own(req, {
    ...newReference("CNT"),
    warehouseId: data.warehouseId,
    scheduledDate: new Date(),
    lines: productIds.map((productId) => ({ productId, expected: onHand.get(productId) ?? 0 })),
  }));
  res.status(201).json(count);
}));

// saisie des quantités comptées
router.patch("/counts/:id", handle(async (req, res) => {
  const { lines } = z.object({ lines: z.array(z.object({ productId: id, counted: z.number().min(0) }).strict()).min(1) }).strict().parse(req.body);
  const count = found(await InventoryCount.findOne(warehouseFilter(req, { _id: paramId(req), status: "draft" })));
  for (const input of lines) {
    const line = count.lines.find((l) => String(l.productId) === input.productId);
    if (!line) throw httpError(400, "Produit absent de cet inventaire");
    line.counted = input.counted;
  }
  await count.save();
  res.json(withDifferences(count));
}));

// soumission : un ajustement en attente par écart, validé par le Manager
router.post("/counts/:id/submit", handle(async (req, res) => {
  const filter = warehouseFilter(req, { _id: paramId(req), status: "draft" });
  const draft = found(await InventoryCount.findOne(filter));
  if (draft.lines.some((l) => l.counted === undefined || l.counted === null)) throw httpError(409, "Toutes les lignes doivent être comptées");

  const count = found(await InventoryCount.findOneAndUpdate(filter, { status: "reconciled", reconciledAt: new Date() }, { new: true }));
  const differences = count.lines.filter((l) => l.counted !== l.expected);
  try {
    await Promise.all(differences.map((l) => StockAdjustment.create(own(req, {
      productId: l.productId,
      warehouseId: count.warehouseId,
      quantity: l.counted - l.expected,
      reason: `Inventaire ${count.reference}`,
      requestedBy: req.user._id,
    }))));
  } catch (err) {
    await StockAdjustment.deleteMany(own(req, { reason: `Inventaire ${count.reference}`, status: "pending" }));
    await InventoryCount.updateOne({ _id: count._id }, { status: "draft", $unset: { reconciledAt: 1 } });
    throw err;
  }
  res.json({ reference: count.reference, submittedAdjustments: differences.length });
}));

router.get("/adjustments", handle(async (req, res) => {
  res.json(await paginate(StockAdjustment, warehouseFilter(req, { requestedBy: req.user._id }), req, [
    { path: "productId", select: "name sku" },
    { path: "warehouseId", select: "name" },
  ]));
}));

export default router;
