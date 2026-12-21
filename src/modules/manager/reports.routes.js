// E. Supervision des achats et ventes, G. Dashboard et rapports
import { Router } from "express";
import { z } from "zod";
import {
  CustomerOrder, Delivery, GoodsReceipt, Invoice, Payment, PurchaseOrder, Quotation, Stock,
} from "../../models/index.js";
import { handle, paginate } from "../admin/http.js";
import { found, own, paramId } from "./common.js";

const router = Router();

// ---------- Consultation seule ----------
const documents = {
  "purchase-orders": [PurchaseOrder, "supplierId"],
  receipts: [GoodsReceipt, "supplierId"],
  quotations: [Quotation, "customerId"],
  orders: [CustomerOrder, "customerId"],
  deliveries: [Delivery, "customerId"],
  invoices: [Invoice, "customerId"],
  payments: [Payment, "customerId supplierId"],
};
for (const [path, [Model, party]] of Object.entries(documents)) {
  const populate = party.split(" ").map((field) => ({ path: field, select: "name" }));
  router.get(`/${path}`, handle(async (req, res) => {
    const { status } = z.object({ status: z.string().max(30).optional() }).parse(req.query);
    res.json(await paginate(Model, own(req, status ? { status } : {}), req, populate));
  }));
  router.get(`/${path}/:id`, handle(async (req, res) => {
    res.json(found(await Model.findOne(own(req, { _id: paramId(req) })).populate(populate)));
  }));
}

// ---------- Statistiques ----------
const period = (req, field) => {
  const { from, to } = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() }).parse(req.query);
  if (to) to.setUTCHours(23, 59, 59, 999);
  return from || to ? { [field]: { ...(from && { $gte: from }), ...(to && { $lte: to }) } } : {};
};
const SOLD = { $in: ["validated", "partial", "paid", "overdue"] };
const BOUGHT = { $in: ["approved", "partially_received", "received"] };
const total = async (Model, match, expression) => {
  const [row] = await Model.aggregate([
    { $match: match },
    { $group: { _id: null, total: { $sum: expression }, count: { $sum: 1 } } },
  ]);
  return { totalMillis: row?.total ?? 0, count: row?.count ?? 0 };
};
const topProducts = (req) => Invoice.aggregate([
  { $match: own(req, { status: SOLD, ...period(req, "issueDate") }) },
  { $unwind: "$lines" },
  { $group: { _id: "$lines.productId", quantity: { $sum: "$lines.quantity" }, totalMillis: { $sum: "$lines.totalMillis" } } },
  { $sort: { quantity: -1 } },
  { $limit: 10 },
  { $lookup: { from: "products", localField: "_id", foreignField: "_id", as: "product" } },
  { $project: { quantity: 1, totalMillis: 1, name: { $first: "$product.name" }, sku: { $first: "$product.sku" } } },
]);

router.get("/dashboard", handle(async (req, res) => {
  const [sales, purchases, stockValue, unpaid, received, paid, best] = await Promise.all([
    total(Invoice, own(req, { status: SOLD, ...period(req, "issueDate") }), "$totalMillis"),
    total(PurchaseOrder, own(req, { status: BOUGHT, ...period(req, "createdAt") }), "$totalMillis"),
    total(Stock, own(req), { $multiply: ["$onHand", "$averageCostMillis"] }),
    total(Invoice, own(req, { status: SOLD, balanceMillis: { $gt: 0 } }), "$balanceMillis"),
    total(Payment, own(req, { status: "posted", direction: "receivable", ...period(req, "paidAt") }), "$amountMillis"),
    total(Payment, own(req, { status: "posted", direction: "payable", ...period(req, "paidAt") }), "$amountMillis"),
    topProducts(req),
  ]);
  res.json({
    sales, purchases, unpaid,
    stockValueMillis: stockValue.totalMillis,
    paymentsReceived: received,
    paymentsMade: paid,
    topProducts: best,
  });
}));

router.get("/unpaid-invoices", handle(async (req, res) => {
  res.json(await paginate(Invoice, own(req, { status: SOLD, balanceMillis: { $gt: 0 } }), req, { path: "customerId", select: "name" }));
}));

// ---------- Export CSV ----------
const cell = (value) => {
  let out = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(out)) out = `'${out}`; // évite les formules dans Excel
  return `"${out.replaceAll('"', '""')}"`;
};

router.get("/export/:type", handle(async (req, res, next) => {
  const type = z.enum(["sales", "purchases", "unpaid"]).parse(req.params.type);
  const [Model, party, filter] = {
    sales: [Invoice, "customerId", { status: SOLD, ...period(req, "issueDate") }],
    purchases: [PurchaseOrder, "supplierId", { status: BOUGHT, ...period(req, "createdAt") }],
    unpaid: [Invoice, "customerId", { status: SOLD, balanceMillis: { $gt: 0 } }],
  }[type];
  const docs = await Model.find(own(req, filter)).populate(party, "name").sort({ createdAt: -1 }).limit(5000);
  const rows = docs.map((d) => [
    d.reference, d[party]?.name, (d.issueDate ?? d.createdAt).toISOString().slice(0, 10), d.status,
    ((d.totalMillis ?? 0) / 1000).toFixed(3),
    d.balanceMillis === undefined ? "" : (d.balanceMillis / 1000).toFixed(3),
  ]);
  const header = ["Reference", "Tiers", "Date", "Statut", "Total TND", "Reste TND"];
  res.attachment(`${type}.csv`).type("text/csv; charset=utf-8");
  res.send("﻿" + [header, ...rows].map((row) => row.map(cell).join(";")).join("\r\n"));
}));

export default router;
