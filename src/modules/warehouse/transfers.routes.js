// F. Transferts entre entrepôts
import { Router } from "express";
import { z } from "zod";
import { Product, StockTransfer, Warehouse } from "../../models/index.js";
import { handle, httpError, id, paginate } from "../admin/http.js";
import { assertOwned, found, own, paramId } from "../manager/common.js";
import { addStock, assertWarehouseAccess, movement, newReference, removeStock, restoreStock, saveMovements, takeBack, undo, warehouseFilter, withoutPrices } from "./common.js";

const router = Router();
const refs = [
  { path: "sourceWarehouseId", select: "name" },
  { path: "destinationWarehouseId", select: "name" },
  { path: "lines.productId", select: "name sku unit" },
];

router.get("/transfers", handle(async (req, res) => {
  res.json(withoutPrices(await paginate(StockTransfer, warehouseFilter(
    req, {}, ["sourceWarehouseId", "destinationWarehouseId"], true,
  ), req, refs)));
}));

router.post("/transfers", handle(async (req, res) => {
  const data = z.object({
    sourceWarehouseId: id,
    destinationWarehouseId: id,
    lines: z.array(z.object({ productId: id, quantity: z.number().positive() }).strict()).min(1),
  }).strict().parse(req.body);
  if (data.sourceWarehouseId === data.destinationWarehouseId) throw httpError(400, "Les deux entrepôts doivent être différents");
  await assertOwned(Warehouse, req, data.sourceWarehouseId);
  await assertOwned(Warehouse, req, data.destinationWarehouseId);
  assertWarehouseAccess(req, data.sourceWarehouseId);
  assertWarehouseAccess(req, data.destinationWarehouseId);
  for (const line of data.lines) await assertOwned(Product, req, line.productId);
  res.status(201).json(withoutPrices(await StockTransfer.create(own(req, {
    ...data,
    ...newReference("TRF"),
    lines: data.lines.map((l) => ({ ...l, unitPriceMillis: 0 })),
  }))));
}));

router.post("/transfers/:id/confirm", handle(async (req, res) => {
  const transferId = paramId(req);
  const existing = found(await StockTransfer.findOne(warehouseFilter(
    req, { _id: transferId }, ["sourceWarehouseId", "destinationWarehouseId"], true,
  )));
  assertWarehouseAccess(req, existing.sourceWarehouseId);
  assertWarehouseAccess(req, existing.destinationWarehouseId);
  const transfer = found(await StockTransfer.findOneAndUpdate(
    own(req, { _id: transferId, status: "draft" }),
    { status: "completed", completedAt: new Date() },
    { new: true },
  ));
  const steps = [() => StockTransfer.updateOne({ _id: transfer._id }, { status: "draft", $unset: { completedAt: 1 } })];
  const { companyId } = req.user;
  try {
    const movements = [];
    for (const line of transfer.lines) {
      const out = [companyId, line.productId, transfer.sourceWarehouseId, line.quantity];
      const { unitCost } = await removeStock(...out, { release: false });
      steps.push(() => restoreStock(...out, 0));
      const into = [companyId, line.productId, transfer.destinationWarehouseId, line.quantity];
      await addStock(...into, unitCost);
      steps.push(() => takeBack(...into));

      const base = { reference: transfer.reference, productId: line.productId, sourceType: "StockTransfer", sourceId: transfer._id, unitCostMillis: unitCost };
      movements.push(
        movement(req, { ...base, warehouseId: transfer.sourceWarehouseId, quantity: -line.quantity, type: "transfer-out" }),
        movement(req, { ...base, warehouseId: transfer.destinationWarehouseId, quantity: line.quantity, type: "transfer-in" }),
      );
    }
    await saveMovements(movements);
  } catch (err) {
    await undo(steps);
    throw err;
  }
  res.json(withoutPrices(transfer));
}));

router.post("/transfers/:id/cancel", handle(async (req, res) => {
  const transferId = paramId(req);
  const existing = found(await StockTransfer.findOne(warehouseFilter(
    req, { _id: transferId }, ["sourceWarehouseId", "destinationWarehouseId"], true,
  )));
  assertWarehouseAccess(req, existing.sourceWarehouseId);
  assertWarehouseAccess(req, existing.destinationWarehouseId);
  res.json(withoutPrices(found(await StockTransfer.findOneAndUpdate(
    own(req, { _id: transferId, status: "draft" }),
    { status: "cancelled" },
    { new: true },
  ))));
}));

export default router;
