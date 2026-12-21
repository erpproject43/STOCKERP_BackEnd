import mongoose from "mongoose";
import { z } from "zod";
import { Product, Stock, StockMovement, Warehouse } from "../../models/index.js";
import { httpError, paginate } from "../admin/http.js";
import { own, search } from "../manager/common.js";

export const newReference = (prefix) => {
  const _id = new mongoose.Types.ObjectId();
  return { _id, reference: `${prefix}-${new Date().getFullYear()}-${String(_id).slice(-10).toUpperCase()}` };
};

const stockKey = (companyId, productId, warehouseId) => ({ companyId, productId, warehouseId });
const onHand = { $ifNull: ["$onHand", 0] };
const reserved = { $ifNull: ["$reserved", 0] };
const average = { $ifNull: ["$averageCostMillis", 0] };

// Entrée de stock avec coût moyen pondéré
export async function addStock(companyId, productId, warehouseId, quantity, unitCost) {
  await Stock.updateOne(stockKey(companyId, productId, warehouseId), [{
    $set: {
      averageCostMillis: { $round: [{ $divide: [{ $add: [{ $multiply: [onHand, average] }, quantity * unitCost] }, { $add: [onHand, quantity] }] }, 0] },
      onHand: { $add: [onHand, quantity] },
      reserved,
    },
  }], { upsert: true, updatePipeline: true });
}

/**
 * Sortie de stock, refusée si la quantité manque.
 * release = true : livraison d'une commande confirmée (la réservation est libérée).
 * release = false : transfert (seul le stock disponible peut sortir).
 */
export async function removeStock(companyId, productId, warehouseId, quantity, { release }) {
  const condition = release
    ? { $and: [{ $gte: ["$onHand", quantity] }, { $gte: ["$reserved", quantity] }] }
    : { $gte: [{ $subtract: ["$onHand", "$reserved"] }, quantity] };
  const before = await Stock.findOneAndUpdate(
    { ...stockKey(companyId, productId, warehouseId), $expr: condition },
    [{
      $set: {
        onHand: { $subtract: [onHand, quantity] },
        reserved: release ? { $max: [0, { $subtract: [reserved, quantity] }] } : reserved,
      },
    }],
    { new: false, updatePipeline: true },
  );
  if (!before) throw httpError(409, "Stock disponible insuffisant");
  return {
    unitCost: before.averageCostMillis,
    released: release ? quantity : 0,
  };
}

// annule une sortie après une erreur
export async function restoreStock(companyId, productId, warehouseId, quantity, released) {
  await Stock.updateOne(stockKey(companyId, productId, warehouseId), { $inc: { onHand: quantity, reserved: released } });
}

export async function takeBack(companyId, productId, warehouseId, quantity) {
  await Stock.updateOne(stockKey(companyId, productId, warehouseId), { $inc: { onHand: -quantity } });
}

// retire les coûts et les prix des réponses
const priceKeys = /(Millis|taxRate)$/;
export function withoutPrices(value) {
  const plain = JSON.parse(JSON.stringify(value));
  const clean = (v) => {
    if (Array.isArray(v)) return v.map(clean);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).filter(([k]) => !priceKeys.test(k)).map(([k, x]) => [k, clean(x)]));
  };
  return clean(plain);
}

export const movement = (req, data) => ({ companyId: req.user.companyId, actorId: req.user._id, ...data });
export const saveMovements = (movements) => Promise.all(movements.map((m) => StockMovement.create(m)));

export function warehouseFilter(req, filter = {}, fields = ["warehouseId"], requireAll = false) {
  const companyFilter = { ...filter, companyId: req.user.companyId };
  if (req.user.role !== "Warehouse") return companyFilter;
  const warehouseFilter = fields.length === 1
    ? { [fields[0]]: { $in: req.warehouseIds || [] } }
    : requireAll
      ? { $and: fields.map((field) => ({ [field]: { $in: req.warehouseIds || [] } })) }
      : { $or: fields.map((field) => ({ [field]: { $in: req.warehouseIds || [] } })) };
  return { $and: [companyFilter, warehouseFilter] };
}

const stockRefs = [
  {
    path: "productId",
    select: "name sku barcode unit minimum categoryId",
    populate: { path: "categoryId", select: "name" },
  },
  { path: "warehouseId", select: "name code city" },
];

const stockStatus = (stock) => {
  const available = stock.onHand - stock.reserved;
  const minimum = stock.productId?.minimum ?? 0;
  return available <= 0 ? "OUT_OF_STOCK" : available <= minimum ? "LOW_STOCK" : "IN_STOCK";
};

const presentStock = (stock) => {
  const item = stock.toObject();
  item.available = stock.onHand - stock.reserved;
  item.physicalQuantity = stock.onHand;
  item.reservedQuantity = stock.reserved;
  item.availableQuantity = item.available;
  item.minimum = stock.productId?.minimum ?? 0;
  item.category = stock.productId?.categoryId?.name || "";
  item.status = stockStatus(stock);
  return item;
};

export async function listStockLevels(req) {
  const query = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    warehouseId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    categoryId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    productId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    search: z.string().trim().max(100).optional(),
    status: z.enum(["IN_STOCK", "LOW_STOCK", "OUT_OF_STOCK"]).optional(),
  }).parse(req.query);
  const productFilter = {
    companyId: req.user.companyId,
    ...(query.categoryId && { categoryId: query.categoryId }),
    ...(query.productId && { _id: query.productId }),
    ...(query.search && search(query.search, ["name", "sku", "barcode"])),
  };
  const hasProductFilter = Boolean(query.categoryId || query.productId || query.search);
  const productIds = hasProductFilter ? await Product.find(productFilter).distinct("_id") : undefined;
  const filter = warehouseFilter(req, {
    ...(query.warehouseId && { warehouseId: query.warehouseId }),
    ...(productIds && { productId: { $in: productIds } }),
  });
  if (query.status) {
    const all = await Stock.find(filter).populate(stockRefs).sort({ createdAt: -1 });
    const matching = all.map(presentStock).filter((stock) => stock.status === query.status);
    const start = (query.page - 1) * query.limit;
    return { items: matching.slice(start, start + query.limit), total: matching.length, page: query.page, limit: query.limit };
  }
  const result = await paginate(Stock, filter, req, stockRefs);
  result.items = result.items.map(presentStock);
  return result;
}

export async function loadWarehouseScope(req, res, next) {
  try {
    if (req.user.role === "Warehouse") {
      req.warehouseIds = await Warehouse.find({
        _id: { $in: req.user.warehouseIds || [] },
        companyId: req.user.companyId,
        active: true,
      }).distinct("_id");
    }
    next();
  } catch (error) {
    next(error);
  }
}

export function assertWarehouseAccess(req, warehouseId) {
  if (req.user.role === "Warehouse"
    && !(req.warehouseIds || []).some((id) => String(id) === String(warehouseId))) {
    throw httpError(403, "Accès refusé à cet entrepôt");
  }
}

export async function undo(steps) {
  for (const step of steps.reverse()) {
    await step().catch((err) => console.error("Stock compensation failed:", err));
  }
}
