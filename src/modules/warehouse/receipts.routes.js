// B. Réception des marchandises
import { Router } from "express";
import { z } from "zod";
import { CompanySettings, GoodsReceipt, PurchaseOrder } from "../../models/index.js";
import { handle, httpError, id, paginate } from "../admin/http.js";
import { found, own, paramId } from "../manager/common.js";
import { addStock, movement, newReference, saveMovements, takeBack, undo, warehouseFilter, withoutPrices } from "./common.js";

const router = Router();
const OPEN = ["approved", "partially_received"];
const poRefs = [
  { path: "supplierId", select: "name" },
  { path: "warehouseId", select: "name" },
  { path: "lines.productId", select: "name sku barcode unit" },
];
// quantités attendues, sans les prix
const expected = (order) => ({
  _id: order._id,
  reference: order.reference,
  status: order.status,
  supplier: order.supplierId,
  warehouse: order.warehouseId,
  expectedDeliveryDate: order.expectedDeliveryDate,
  lines: order.lines.map((l) => ({
    lineId: l._id,
    product: l.productId,
    ordered: l.quantity,
    received: l.quantityReceived,
    remaining: Math.max(0, l.quantity - l.quantityReceived),
  })),
});

router.get("/purchase-orders", handle(async (req, res) => {
  const result = await paginate(PurchaseOrder, warehouseFilter(req, { status: { $in: OPEN } }), req, poRefs);
  res.json({ ...result, items: result.items.map(expected) });
}));
router.get("/purchase-orders/:id", handle(async (req, res) => {
  res.json(expected(found(await PurchaseOrder.findOne(warehouseFilter(req, { _id: paramId(req) })).populate(poRefs))));
}));

router.get("/receipts", handle(async (req, res) => {
  res.json(withoutPrices(await paginate(GoodsReceipt, warehouseFilter(req), req, [{ path: "supplierId", select: "name" }, { path: "warehouseId", select: "name" }])));
}));

// enregistre ce qui est réellement arrivé (brouillon, le stock ne change pas encore)
router.post("/receipts", handle(async (req, res) => {
  const data = z.object({
    purchaseOrderId: id,
    lines: z.array(z.object({
      lineId: id,
      quantity: z.number().min(0), // reçue en bon état
      damaged: z.number().min(0).optional(),
      note: z.string().trim().max(500).optional(),
    }).strict()).min(1),
  }).strict().parse(req.body);
  if (new Set(data.lines.map((l) => l.lineId)).size !== data.lines.length) throw httpError(400, "Ligne répétée");

  const order = found(await PurchaseOrder.findOne(warehouseFilter(req, { _id: data.purchaseOrderId })));
  if (!OPEN.includes(order.status)) throw httpError(409, "Commande non confirmée ou déjà reçue");

  const discrepancies = [];
  const lines = data.lines.map((input) => {
    const source = order.lines.id(input.lineId);
    if (!source) throw httpError(400, "Ligne inconnue dans cette commande");
    const remaining = Math.max(0, source.quantity - source.quantityReceived);
    const damaged = input.damaged ?? 0;
    const missing = Math.max(0, remaining - input.quantity - damaged);
    if (damaged || missing) discrepancies.push({ lineId: input.lineId, missing, damaged, note: input.note ?? "" });
    return {
      orderLineId: source._id,
      productId: source.productId,
      description: source.description,
      quantity: input.quantity,
      damagedQuantity: damaged,
      note: input.note ?? "",
      unitPriceMillis: source.unitPriceMillis,
    };
  });
  const receipt = await GoodsReceipt.create(own(req, {
    ...newReference("GRN"),
    purchaseOrderId: order._id,
    supplierId: order.supplierId,
    warehouseId: order.warehouseId,
    lines,
    audit: [{ actorId: req.user._id, action: "created", at: new Date() }],
  }));
  res.status(201).json({ receipt: withoutPrices(receipt), discrepancies });
}));

// validation : le stock augmente
router.post("/receipts/:id/validate", handle(async (req, res) => {
  const receipt = found(await GoodsReceipt.findOneAndUpdate(
    warehouseFilter(req, { _id: paramId(req), status: "draft" }),
    { status: "validated", validatedAt: new Date(), validatedBy: req.user._id },
    { new: true },
  ));
  const steps = [() => GoodsReceipt.updateOne({ _id: receipt._id }, { status: "draft", $unset: { validatedAt: 1, validatedBy: 1 } })];
  try {
    const order = found(await PurchaseOrder.findOne(warehouseFilter(req, { _id: receipt.purchaseOrderId })));
    if (!OPEN.includes(order.status)) throw httpError(409, "Commande non confirmée ou déjà reçue");
    const settings = await CompanySettings.findOne(own(req));
    const previous = { lines: order.toObject().lines, status: order.status };

    for (const line of receipt.lines) {
      const source = order.lines.id(line.orderLineId) ?? order.lines.find((l) => String(l.productId) === String(line.productId));
      if (!source) throw httpError(409, "La commande a changé");
      if (!settings?.allowOverReceipt && source.quantityReceived + line.quantity > source.quantity) {
        throw httpError(409, "Quantité supérieure à la commande (sur-réception non autorisée)");
      }
      source.quantityReceived += line.quantity;
      source.amountReceivedMillis += Math.round(line.quantity * line.unitPriceMillis);
    }
    const status = order.lines.every((l) => l.quantityReceived >= l.quantity) ? "received" : "partially_received";
    // updatedAt : refuse si une autre réception vient de modifier la commande
    const updated = await PurchaseOrder.findOneAndUpdate(
      { _id: order._id, companyId: req.user.companyId, updatedAt: order.updatedAt },
      { lines: order.toObject().lines, status },
      { new: true },
    );
    if (!updated) throw httpError(409, "La commande vient d'être modifiée, réessayez");
    steps.push(() => PurchaseOrder.updateOne({ _id: order._id, companyId: req.user.companyId }, previous));

    const movements = [];
    for (const line of receipt.lines) {
      if (!line.quantity) continue;
      const args = [req.user.companyId, line.productId, receipt.warehouseId, line.quantity];
      await addStock(...args, line.unitPriceMillis);
      steps.push(() => takeBack(...args));
      movements.push(movement(req, {
        reference: receipt.reference, productId: line.productId, warehouseId: receipt.warehouseId,
        quantity: line.quantity, type: "receipt", sourceType: "GoodsReceipt", sourceId: receipt._id,
        unitCostMillis: line.unitPriceMillis, note: line.note,
      }));
    }
    await saveMovements(movements);
  } catch (err) {
    await undo(steps);
    throw err;
  }
  res.json(withoutPrices(receipt));
}));

export default router;
