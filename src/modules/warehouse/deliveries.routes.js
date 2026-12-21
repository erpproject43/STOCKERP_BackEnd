// C. Sorties et livraisons
import { Router } from "express";
import { z } from "zod";
import { CustomerOrder, Delivery, Stock } from "../../models/index.js";
import { handle, httpError, id, paginate } from "../admin/http.js";
import { found, own, paramId } from "../manager/common.js";
import { movement, newReference, removeStock, restoreStock, saveMovements, undo, warehouseFilter } from "./common.js";

const router = Router();
const OPEN = ["confirmed", "partially_delivered"];
const refs = [
  { path: "customerId", select: "name city phone" },
  { path: "warehouseId", select: "name" },
  { path: "lines.productId", select: "name sku barcode unit" },
];

// quantités demandées et stock physique, sans les prix
async function toPrepare(req, order) {
  const lines = await Promise.all(order.lines.map(async (l) => {
    const stock = await Stock.findOne(own(req, {
      productId: l.productId?._id ?? l.productId,
      warehouseId: order.warehouseId?._id ?? order.warehouseId,
    }));
    return {
      lineId: l._id,
      product: l.productId,
      ordered: l.quantity,
      delivered: l.quantityDelivered,
      remaining: Math.max(0, l.quantity - l.quantityDelivered),
      onHand: stock?.onHand ?? 0,
    };
  }));
  return { _id: order._id, reference: order.reference, status: order.status, customer: order.customerId, warehouse: order.warehouseId, lines };
}

router.get("/orders-to-deliver", handle(async (req, res) => {
  const result = await paginate(CustomerOrder, warehouseFilter(req, { status: { $in: OPEN } }), req, refs);
  res.json({ ...result, items: await Promise.all(result.items.map((o) => toPrepare(req, o))) });
}));
router.get("/orders-to-deliver/:id", handle(async (req, res) => {
  const order = found(await CustomerOrder.findOne(warehouseFilter(req, { _id: paramId(req) })).populate(refs));
  res.json(await toPrepare(req, order));
}));

router.get("/deliveries", handle(async (req, res) => {
  const { status } = z.object({ status: z.enum(["draft", "validated"]).optional() }).parse(req.query);
  const result = await paginate(Delivery, warehouseFilter(req, status ? { status } : {}), req, refs);
  // pas de prix pour le magasinier
  result.items = result.items.map((d) => {
    const data = d.toObject();
    data.lines = data.lines.map(({ _id, productId, quantity, unavailableQuantity, note }) => ({ _id, productId, quantity, unavailableQuantity, note }));
    return data;
  });
  res.json(result);
}));

// préparation : quantités réellement préparées, produits indisponibles
router.post("/deliveries", handle(async (req, res) => {
  const data = z.object({
    orderId: id,
    lines: z.array(z.object({
      lineId: id,
      quantity: z.number().min(0),
      unavailable: z.number().min(0).optional(),
      note: z.string().trim().max(500).optional(),
    }).strict()).min(1),
  }).strict().parse(req.body);
  if (new Set(data.lines.map((l) => l.lineId)).size !== data.lines.length) throw httpError(400, "Ligne répétée");

  const order = found(await CustomerOrder.findOne(warehouseFilter(req, { _id: data.orderId })));
  if (!OPEN.includes(order.status)) throw httpError(409, "Commande non confirmée ou déjà livrée");
  const lines = data.lines.map((input) => {
    const source = order.lines.id(input.lineId);
    if (!source) throw httpError(400, "Ligne inconnue dans cette commande");
    if (source.quantityDelivered + input.quantity > source.quantity) throw httpError(409, "Quantité supérieure à la commande");
    return {
      orderLineId: source._id,
      productId: source.productId,
      description: source.description,
      quantity: input.quantity,
      unavailableQuantity: input.unavailable ?? 0,
      note: input.note ?? "",
      unitPriceMillis: source.unitPriceMillis,
    };
  });
  const delivery = await Delivery.create(own(req, {
    ...newReference("DLV"),
    orderId: order._id,
    customerId: order.customerId,
    warehouseId: order.warehouseId,
    responsible: req.user.name,
    lines,
  }));
  res.status(201).json({ _id: delivery._id, reference: delivery.reference, status: delivery.status });
}));

// confirmation de sortie : le stock diminue
router.post("/deliveries/:id/validate", handle(async (req, res) => {
  const delivery = found(await Delivery.findOneAndUpdate(
    warehouseFilter(req, { _id: paramId(req), status: "draft" }),
    { status: "validated", validatedAt: new Date(), validatedBy: req.user._id },
    { new: true },
  ));
  const steps = [() => Delivery.updateOne({ _id: delivery._id }, { status: "draft", $unset: { validatedAt: 1, validatedBy: 1 } })];
  try {
    if (!delivery.lines.some((l) => l.quantity > 0)) throw httpError(409, "Aucune quantité à livrer");
    const order = found(await CustomerOrder.findOne(warehouseFilter(req, { _id: delivery.orderId })));
    if (!OPEN.includes(order.status)) throw httpError(409, "Commande non confirmée ou déjà livrée");
    const previous = { lines: order.toObject().lines, status: order.status };

    for (const line of delivery.lines) {
      const source = order.lines.id(line.orderLineId) ?? order.lines.find((l) => String(l.productId) === String(line.productId));
      if (!source || source.quantityDelivered + line.quantity > source.quantity) throw httpError(409, "La commande a changé");
      source.quantityDelivered += line.quantity;
    }
    const status = order.lines.every((l) => l.quantityDelivered >= l.quantity) ? "delivered" : "partially_delivered";
    const updated = await CustomerOrder.findOneAndUpdate(
      { _id: order._id, companyId: req.user.companyId, updatedAt: order.updatedAt },
      { lines: order.toObject().lines, status },
      { new: true },
    );
    if (!updated) throw httpError(409, "La commande vient d'être modifiée, réessayez");
    steps.push(() => CustomerOrder.updateOne({ _id: order._id, companyId: req.user.companyId }, previous));

    const movements = [];
    for (const line of delivery.lines) {
      if (!line.quantity) continue;
      const args = [req.user.companyId, line.productId, delivery.warehouseId, line.quantity];
      const { unitCost, released } = await removeStock(...args, { release: true });
      steps.push(() => restoreStock(...args, released));
      movements.push(movement(req, {
        reference: delivery.reference, productId: line.productId, warehouseId: delivery.warehouseId,
        quantity: -line.quantity, type: "delivery", sourceType: "Delivery", sourceId: delivery._id,
        unitCostMillis: unitCost, note: line.note,
      }));
    }
    await saveMovements(movements);
  } catch (err) {
    await undo(steps);
    throw err;
  }
  res.json({ _id: delivery._id, reference: delivery.reference, status: delivery.status });
}));

export default router;
