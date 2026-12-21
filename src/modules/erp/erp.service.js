import mongoose from "mongoose";
import { withTransaction } from "../../config/database.js";
import {
  Category, Company, CompanySettings, Customer, CustomerOrder, Delivery,
  EmailOutbox, GoodsReceipt, InventoryCount, Invoice, Notification, Payment, Product,
  PurchaseOrder, Quotation, Role, Stock, StockMovement, StockTransfer,
  Supplier, User, Warehouse,
} from "../../models/index.js";
import { ApiError, assert } from "../../utils/errors.js";
import { calculateLine, fromMillis, toMillis, weightedAverageCost } from "../../utils/money.js";
import { getPagination, paginationResult } from "../../utils/pagination.js";
import { nextReference } from "../../utils/reference.js";

const isObjectId = (value) => mongoose.isValidObjectId(value);
const idOf = (value) => String(value?._id ?? value);

function publicItem(document) {
  if (!document) return document;
  const modelName = document.constructor?.modelName;
  const item = document.toObject ? document.toObject({ depopulate: false }) : { ...document };
  for (const key of [
    "passwordHash", "verificationCodeHash", "verificationExpiresAt",
    "passwordResetHash", "passwordResetExpiresAt", "refreshTokenHash",
    "refreshTokenExpiresAt", "tokenVersion",
  ]) delete item[key];
  const convert = (value) => {
    if (Array.isArray(value)) return value.map(convert);
    if (!value || typeof value !== "object" || value instanceof Date || value._bsontype === "ObjectId") return value;
    for (const key of [
      "passwordHash", "verificationCodeHash", "verificationExpiresAt",
      "passwordResetHash", "passwordResetExpiresAt", "refreshTokenHash",
      "refreshTokenExpiresAt", "tokenVersion",
    ]) delete value[key];
    for (const [key, child] of Object.entries(value)) {
      if (key.endsWith("Millis") && typeof child === "number") {
        const apiKey = key.slice(0, -6);
        value[apiKey] = fromMillis(child);
        delete value[key];
      } else if (key.endsWith("Id") && child?._id) {
        value[key] = convert(child);
        value[key.slice(0, -2)] = child.name || child.reference || String(child._id);
      } else if (key === "_id") {
        value.id = String(child);
      } else {
        value[key] = convert(child);
      }
    }
    return value;
  };
  convert(item);
  item.id = item.reference || String(item._id);
  if (item.createdAt && !item.date) item.date = item.createdAt;
  if (item.issueDate) item.issued = item.issueDate;
  if (item.dueDate) item.due = item.dueDate;
  if (item.paidAt) item.date = item.paidAt;
  if (modelName === "Product") {
    item.purchase = item.purchaseCost;
    item.selling = item.sellingPrice;
  }
  if (modelName === "StockTransfer") {
    item.source = item.sourceWarehouse || "";
    item.destination = item.destinationWarehouse || "";
  }
  if (modelName === "StockMovement") item.source = item.sourceType || item.reference;
  if (modelName === "GoodsReceipt" && item.validatedAt) item.received = item.validatedAt;
  if (modelName === "Delivery" && item.responsible) item.driver = item.responsible;
  if (modelName === "CustomerOrder") item.reservation = item.confirmedAt ? "Reserved" : "Not reserved";
  if (modelName === "Notification") item.status = item.readAt ? "Read" : "Unread";
  if (typeof item.active === "boolean" && !item.status) item.status = item.active ? "Active" : "Archived";
  return item;
}

function publicList(documents) {
  return documents.map(publicItem);
}

export function hasWarehouseScope(user) {
  return user.role === "Warehouse" || user.warehouseIds.length > 0;
}

function scopeFilter(user, extra = {}, warehouseScoped = false, warehouseFields = []) {
  const filter = { companyId: user.companyId, ...extra };
  if (warehouseScoped && hasWarehouseScope(user)) {
    if (extra.warehouseId) {
      assert(user.warehouseIds.includes(String(extra.warehouseId)), 403, "WAREHOUSE_FORBIDDEN", "You do not have access to this warehouse.");
    } else if (warehouseFields.length) {
      filter.$and = [
        ...(filter.$and || []),
        { $or: warehouseFields.map((field) => ({ [field]: { $in: user.warehouseIds } })) },
      ];
    } else {
      filter.warehouseId = { $in: user.warehouseIds };
    }
  }
  return filter;
}

export async function findTenantRecord(Model, id, companyId, session) {
  const query = isObjectId(id)
    ? { _id: id, companyId }
    : { reference: id, companyId };
  let operation = Model.findOne(query);
  if (session) operation = operation.session(session);
  const result = await operation;
  assert(result, 404, "RECORD_NOT_FOUND", "The requested record was not found.");
  return result;
}

export async function populateTenant(Model, document, paths, companyId) {
  const tenantPaths = paths.map((entry) => typeof entry === "string"
    ? { path: entry, match: { companyId } }
    : { ...entry, match: { companyId, ...(entry.match || {}) } });
  return Model.populate(document, tenantPaths);
}

async function resolveByName(Model, value, companyId, session, fields = ["name", "sku", "code", "reference"]) {
  assert(value, 400, "MISSING_REFERENCE", `A ${Model.modelName} reference is required.`);
  const query = isObjectId(value)
    ? { _id: value, companyId }
    : { companyId, $or: fields.map((field) => ({ [field]: new RegExp(`^${escapeRegex(String(value))}$`, "i") })) };
  let operation = Model.findOne(query);
  if (session) operation = operation.session(session);
  const result = await operation;
  assert(result, 404, "RELATED_RECORD_NOT_FOUND", `The selected ${Model.modelName.toLowerCase()} was not found.`);
  return result;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ensureWarehouseAccess(user, warehouseId) {
  if (hasWarehouseScope(user)) {
    assert(user.warehouseIds.includes(String(warehouseId)), 403, "WAREHOUSE_FORBIDDEN", "You do not have access to this warehouse.");
  }
}

function searchFilter(query, fields) {
  const filter = {};
  if (query.status) {
    if (["active", "inactive"].includes(query.status)) filter.active = query.status === "active";
    else filter.status = query.status;
  }
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from) filter.createdAt.$gte = new Date(query.from);
    if (query.to) filter.createdAt.$lte = new Date(`${query.to}T23:59:59.999Z`);
  }
  for (const key of ["warehouseId", "productId", "customerId", "supplierId", "invoiceId", "purchaseOrderId"]) {
    if (query[key]) {
      assert(isObjectId(query[key]), 400, "INVALID_FILTER", `${key} must be a valid record identifier.`);
      filter[key] = query[key];
    }
  }
  if (query.from || query.to) {
    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;
    assert((!from || !Number.isNaN(from.getTime())) && (!to || !Number.isNaN(to.getTime())), 400, "INVALID_DATE", "Date filters must be valid dates.");
    assert(!from || !to || from <= to, 400, "INVALID_DATE_RANGE", "The from date must not be after the to date.");
  }
  if (query.search && fields.length) {
    const pattern = new RegExp(escapeRegex(query.search.slice(0, 100)), "i");
    filter.$or = fields.map((field) => ({ [field]: pattern }));
  }
  return filter;
}

export async function listRecords(Model, user, query, {
  searchFields = [], populate = [], extra = {}, warehouseScoped = false, warehouseFields = [],
} = {}) {
  const { page, pageSize, skip } = getPagination(query);
  const search = searchFilter(query, searchFields);
  const searchOr = search.$or;
  const extraOr = extra.$or;
  delete search.$or;
  const extraFilters = { ...extra };
  delete extraFilters.$or;
  const filterInput = { ...search, ...extraFilters };
  const andConditions = [...(search.$and || []), ...(extraFilters.$and || [])];
  if (searchOr) andConditions.push({ $or: searchOr });
  if (extraOr) andConditions.push({ $or: extraOr });
  delete filterInput.$and;
  delete filterInput.$or;
  if (andConditions.length) filterInput.$and = andConditions;
  const filter = scopeFilter(user, filterInput, warehouseScoped, warehouseFields);
  const [documents, total] = await Promise.all([
    Model.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    Model.countDocuments(filter),
  ]);
  const populated = populate.length ? await populateTenant(Model, documents, populate, user.companyId) : documents;
  return { items: publicList(populated), pagination: paginationResult(page, pageSize, total) };
}

function inputObject(body, allowed) {
  const forbidden = ["companyId", "actorId", "status", "reference", "_id", "id"];
  for (const key of forbidden) {
    assert(body[key] === undefined, 400, "FORBIDDEN_FIELD", `${key} is assigned by the server and cannot be supplied.`);
  }
  const unexpected = Object.keys(body).filter((key) => !allowed.includes(key));
  assert(unexpected.length === 0, 400, "UNKNOWN_FIELDS", "The request contains unsupported fields.", unexpected);
  const result = {};
  for (const key of allowed) if (body[key] !== undefined) result[key] = body[key];
  return result;
}

async function ensureRelated(Model, id, companyId, session) {
  return resolveByName(Model, id, companyId, session);
}

async function normalizeLines(rawLines, companyId, session, defaultTaxRate = 0, defaultPriceType = "sellingPriceMillis") {
  assert(Array.isArray(rawLines) && rawLines.length > 0, 400, "LINES_REQUIRED", "At least one transaction line is required.");
  const lines = [];
  const seenProducts = new Set();
  for (const raw of rawLines) {
    const product = await ensureRelated(Product, raw.productId || raw.product || raw.sku, companyId, session);
    assert(!seenProducts.has(String(product._id)), 400, "DUPLICATE_PRODUCT_LINE", "Each product may appear only once in a transaction.");
    seenProducts.add(String(product._id));
    const unitPrice = raw.unitPrice ?? raw.unitCost ?? raw.price;
    const priceMillis = unitPrice === undefined ? product[defaultPriceType] : toMillis(unitPrice, "unitPrice");
    const calculated = calculateLine({
      quantity: raw.quantity,
      unitPrice: fromMillis(priceMillis),
      discount: raw.discount ?? 0,
      taxRate: raw.taxRate ?? defaultTaxRate,
    });
    lines.push({
      productId: product._id,
      description: raw.description || product.name,
      quantity: calculated.quantity,
      quantityReceived: Number(raw.quantityReceived || 0),
      quantityDelivered: Number(raw.quantityDelivered || 0),
      unitPriceMillis: calculated.unitPriceMillis,
      discountMillis: calculated.discountMillis,
      taxRate: calculated.taxRate,
      subtotalMillis: calculated.subtotalMillis,
      taxMillis: calculated.taxMillis,
      totalMillis: calculated.totalMillis,
    });
  }
  return lines;
}

async function companyTaxRate(companyId, session) {
  let query = CompanySettings.findOne({ companyId });
  if (session) query = query.session(session);
  const settings = await query;
  return settings?.vatRate ?? 19;
}

function sumLines(lines) {
  return lines.reduce((totals, line) => ({
    subtotalMillis: totals.subtotalMillis + line.subtotalMillis,
    taxMillis: totals.taxMillis + line.taxMillis,
    totalMillis: totals.totalMillis + line.totalMillis,
  }), { subtotalMillis: 0, taxMillis: 0, totalMillis: 0 });
}

async function getStock(companyId, productId, warehouseId, session) {
  let query = Stock.findOne({ companyId, productId, warehouseId });
  if (session) query = query.session(session);
  let stock = await query;
  if (!stock) {
    const created = await Stock.create([{
      companyId, productId, warehouseId, onHand: 0, reserved: 0, averageCostMillis: 0,
    }], { session });
    [stock] = created;
  }
  return stock;
}

async function writeMovement({ companyId, productId, warehouseId, quantity, type, sourceType, sourceId, unitCostMillis = 0, actorId, note = "" }, session) {
  const reference = await nextReference(companyId, "MOV", session);
  const [movement] = await StockMovement.create([{
    companyId, reference, productId, warehouseId, quantity, type, sourceType, sourceId,
    unitCostMillis, actorId, note,
  }], { session });
  return movement;
}

async function queueBusinessNotification(companyId, { title, body, category }, session) {
  const [settings, company] = await Promise.all([
    CompanySettings.findOne({ companyId }).session(session),
    Company.findById(companyId).session(session),
  ]);
  const preferenceKey = category === "inventory" ? "lowStock"
    : category === "finance" ? "payments"
      : category === "sales" ? "deliveries" : null;
  const shouldShowInApp = settings?.notificationPreferences?.inApp !== false;
  let notification;
  if (shouldShowInApp) {
    [notification] = await Notification.create([{
      companyId, userId: null, title, body, category,
    }], { session });
  }
  const categoryAllowsEmail = !preferenceKey || settings?.notificationPreferences?.[preferenceKey] !== false;
  if (settings?.notificationPreferences?.email && categoryAllowsEmail && company?.financeEmail) {
    await EmailOutbox.create([{
      companyId,
      recipient: company.financeEmail,
      subject: `STOCKERP: ${title}`,
      text: body,
    }], { session });
  }
  return notification;
}

function audit(actorId, action, note = "") {
  return { actorId, action, at: new Date(), note };
}

export async function createProduct(user, body) {
  const values = inputObject(body, ["name", "sku", "barcode", "categoryId", "category", "purchase", "purchaseCost", "selling", "sellingPrice", "minimum", "unit", "openingStock", "stock", "warehouseId"]);
  return withTransaction(async (session) => {
    const category = await ensureRelated(Category, values.categoryId || values.category, user.companyId, session);
    const product = await Product.create([{
      companyId: user.companyId,
      name: values.name,
      sku: values.sku,
      barcode: values.barcode || "",
      categoryId: category._id,
      purchaseCostMillis: toMillis(values.purchaseCost ?? values.purchase ?? 0, "purchase"),
      sellingPriceMillis: toMillis(values.sellingPrice ?? values.selling, "selling"),
      minimum: Number(values.minimum || 0),
      unit: values.unit || "unit",
    }], { session }).then(([created]) => created);
    const openingStock = Number(values.openingStock ?? values.stock ?? 0);
    assert(Number.isFinite(openingStock) && openingStock >= 0, 400, "INVALID_QUANTITY", "Opening stock must be a non-negative number.");
    if (openingStock > 0) {
      let warehouse;
      if (values.warehouseId) warehouse = await ensureRelated(Warehouse, values.warehouseId, user.companyId, session);
      else warehouse = await Warehouse.findOne({ companyId: user.companyId, active: true }).session(session);
      assert(warehouse, 422, "WAREHOUSE_REQUIRED", "Create a warehouse or provide warehouseId to record opening stock.");
      ensureWarehouseAccess(user, warehouse._id);
      const costMillis = product.purchaseCostMillis;
      const stock = await getStock(user.companyId, product._id, warehouse._id, session);
      stock.onHand += openingStock;
      stock.averageCostMillis = weightedAverageCost(stock.onHand - openingStock, stock.averageCostMillis, openingStock, costMillis);
      await stock.save({ session });
      await writeMovement({
        companyId: user.companyId, productId: product._id, warehouseId: warehouse._id,
        quantity: openingStock, type: "opening", sourceType: "product", sourceId: product._id,
        unitCostMillis: costMillis, actorId: user.id,
      }, session);
    }
    return publicItem(product);
  });
}

export async function updateProduct(user, id, body) {
  const values = inputObject(body, ["name", "sku", "barcode", "categoryId", "category", "purchase", "purchaseCost", "selling", "sellingPrice", "minimum", "unit", "active"]);
  const product = await findTenantRecord(Product, id, user.companyId);
  if (values.categoryId || values.category) {
    const category = await ensureRelated(Category, values.categoryId || values.category, user.companyId);
    product.categoryId = category._id;
  }
  for (const key of ["name", "sku", "barcode", "minimum", "unit", "active"]) {
    if (values[key] !== undefined) product[key] = values[key];
  }
  if (values.purchaseCost !== undefined || values.purchase !== undefined) {
    product.purchaseCostMillis = toMillis(values.purchaseCost ?? values.purchase, "purchase");
  }
  if (values.sellingPrice !== undefined || values.selling !== undefined) {
    product.sellingPriceMillis = toMillis(values.sellingPrice ?? values.selling, "selling");
  }
  await product.save();
  return publicItem(product);
}

export async function listProducts(user, query) {
  const result = await listRecords(Product, user, query, { searchFields: ["name", "sku", "barcode"], populate: ["categoryId"] });
  for (const product of result.items) {
    const stockFilter = { companyId: user.companyId, productId: product._id };
    if (hasWarehouseScope(user)) stockFilter.warehouseId = { $in: user.warehouseIds };
    const stocks = await Stock.find(stockFilter);
    product.stock = stocks.reduce((sum, stock) => sum + stock.onHand, 0);
    product.reserved = stocks.reduce((sum, stock) => sum + stock.reserved, 0);
    product.available = product.stock - product.reserved;
    product.purchase = product.purchaseCost || 0;
    product.selling = product.sellingPrice || 0;
    product.category = product.categoryId?.name || "";
  }
  return result;
}

export async function listStock(user, query) {
  const result = await listRecords(Stock, user, query, { populate: ["productId", "warehouseId"], warehouseScoped: true });
  for (const record of result.items) record.available = record.onHand - record.reserved;
  return result;
}

export async function adjustStock(user, body) {
  const values = inputObject(body, ["productId", "product", "warehouseId", "quantity", "reason", "unitCost"]);
  return withTransaction(async (session) => {
    const product = await ensureRelated(Product, values.productId || values.product, user.companyId, session);
    const warehouse = await ensureRelated(Warehouse, values.warehouseId, user.companyId, session);
    ensureWarehouseAccess(user, warehouse._id);
    const quantity = Number(values.quantity);
    assert(Number.isFinite(quantity) && quantity !== 0, 400, "INVALID_QUANTITY", "Adjustment quantity must be non-zero.");
    const stock = await getStock(user.companyId, product._id, warehouse._id, session);
    assert(stock.onHand + quantity >= stock.reserved, 422, "STOCK_BELOW_RESERVED", "Adjustment would reduce stock below the reserved quantity.");
    const costMillis = values.unitCost === undefined ? stock.averageCostMillis : toMillis(values.unitCost, "unitCost");
    stock.onHand += quantity;
    if (quantity > 0 && values.unitCost !== undefined) {
      stock.averageCostMillis = weightedAverageCost(stock.onHand - quantity, stock.averageCostMillis, quantity, costMillis);
    }
    await stock.save({ session });
    const movement = await writeMovement({
      companyId: user.companyId, productId: product._id, warehouseId: warehouse._id,
      quantity, type: "adjustment", sourceType: "manual-adjustment", sourceId: stock._id,
      unitCostMillis: costMillis, actorId: user.id, note: values.reason || "",
    }, session);
    if (stock.onHand <= product.minimum) {
      await queueBusinessNotification(user.companyId, {
        title: `Low stock: ${product.name}`,
        body: `${product.name} (${product.sku}) has ${stock.onHand} unit(s) on hand; minimum is ${product.minimum}.`,
        category: "inventory",
      }, session);
    }
    return { stock: publicItem(stock), movement: publicItem(movement) };
  });
}

export async function listCategories(user, query) {
  const result = await listRecords(Category, user, query, { searchFields: ["name", "code"] });
  for (const item of result.items) {
    item.productCount = await Product.countDocuments({ companyId: user.companyId, categoryId: item._id, active: true });
    item.products = item.productCount;
    const products = await Product.find({ companyId: user.companyId, categoryId: item._id }, "_id");
    const stocks = await Stock.find({ companyId: user.companyId, productId: { $in: products.map((p) => p._id) } });
    item.stockValue = fromMillis(stocks.reduce((sum, stock) => sum + stock.onHand * stock.averageCostMillis, 0));
  }
  return result;
}

export async function createGeneric(Model, user, body, allowed, { searchModel = Model } = {}) {
  const values = inputObject(body, allowed);
  const record = await searchModel.create({ ...values, companyId: user.companyId });
  return publicItem(record);
}

export async function updateGeneric(Model, user, id, body, allowed) {
  const values = inputObject(body, allowed);
  const record = await findTenantRecord(Model, id, user.companyId);
  Object.assign(record, values);
  await record.save();
  return publicItem(record);
}

export async function archiveGeneric(Model, user, id) {
  const record = await findTenantRecord(Model, id, user.companyId);
  if (Model === Warehouse) {
    const stockInUse = await Stock.exists({
      companyId: user.companyId,
      warehouseId: record._id,
      $or: [{ onHand: { $gt: 0 } }, { reserved: { $gt: 0 } }],
    });
    const pendingPurchase = await PurchaseOrder.exists({
      companyId: user.companyId,
      warehouseId: record._id,
      status: { $in: ["draft", "submitted", "approved", "partially_received"] },
    });
    assert(!stockInUse && !pendingPurchase, 409, "WAREHOUSE_IN_USE", "A warehouse with stock or active purchasing workflows cannot be archived.");
  }
  if (Model === User) {
    assert(String(record._id) !== user.id, 403, "SELF_DEACTIVATION", "You cannot deactivate your own account.");
    if (record.role === "Admin" && record.active) {
      const activeAdmins = await User.countDocuments({ companyId: user.companyId, role: "Admin", active: true });
      assert(activeAdmins > 1, 409, "LAST_ADMIN", "The company's last active administrator cannot be deactivated.");
    }
  }
  if ("active" in record) record.active = false;
  else if ("status" in record) {
    assert(["draft", "cancelled", "rejected"].includes(record.status), 409, "RECORD_IN_USE", "This record cannot be deleted because it has business history.");
    record.status = "cancelled";
  } else throw new ApiError(405, "DELETE_NOT_SUPPORTED", "This resource cannot be deleted.");
  await record.save();
  return publicItem(record);
}

export async function listWarehouses(user, query) {
  const result = await listRecords(Warehouse, user, query, {
    searchFields: ["name", "code", "city"],
    ...(hasWarehouseScope(user) ? { extra: { _id: { $in: user.warehouseIds } } } : {}),
  });
  for (const item of result.items) {
    const stockRows = await Stock.find({ companyId: user.companyId, warehouseId: item._id });
    item.productCount = new Set(stockRows.filter((stock) => stock.onHand > 0).map((stock) => String(stock.productId))).size;
    item.products = item.productCount;
  }
  return result;
}

export async function createTransfer(user, body) {
  const values = inputObject(body, ["sourceWarehouseId", "source", "destinationWarehouseId", "destination", "lines", "productId", "product", "quantity"]);
  return withTransaction(async (session) => {
    const source = await ensureRelated(Warehouse, values.sourceWarehouseId || values.source, user.companyId, session);
    const destination = await ensureRelated(Warehouse, values.destinationWarehouseId || values.destination, user.companyId, session);
    assert(String(source._id) !== String(destination._id), 400, "INVALID_TRANSFER", "Source and destination warehouses must differ.");
    ensureWarehouseAccess(user, source._id);
    ensureWarehouseAccess(user, destination._id);
    const rawLines = values.lines || (values.product || values.productId
      ? [{ productId: values.productId || values.product, quantity: values.quantity }]
      : []);
    const lines = await normalizeLines(rawLines, user.companyId, session);
    const reference = await nextReference(user.companyId, "TRF", session);
    const [transfer] = await StockTransfer.create([{
      companyId: user.companyId, reference, sourceWarehouseId: source._id,
      destinationWarehouseId: destination._id, lines,
    }], { session });
    return publicItem(transfer);
  });
}

export async function completeTransfer(user, id) {
  return withTransaction(async (session) => {
    const transfer = await findTenantRecord(StockTransfer, id, user.companyId, session);
    assert(transfer.status === "draft", 409, "INVALID_STATE", "Only draft transfers can be completed.");
    ensureWarehouseAccess(user, transfer.sourceWarehouseId);
    ensureWarehouseAccess(user, transfer.destinationWarehouseId);
    for (const line of transfer.lines) {
      const source = await getStock(user.companyId, line.productId, transfer.sourceWarehouseId, session);
      assert(source.onHand - source.reserved >= line.quantity, 422, "INSUFFICIENT_STOCK", "Transfer quantity exceeds available stock.");
      source.onHand -= line.quantity;
      await source.save({ session });
      const destination = await getStock(user.companyId, line.productId, transfer.destinationWarehouseId, session);
      const previous = destination.onHand;
      destination.onHand += line.quantity;
      destination.averageCostMillis = weightedAverageCost(previous, destination.averageCostMillis, line.quantity, source.averageCostMillis);
      await destination.save({ session });
      await writeMovement({
        companyId: user.companyId, productId: line.productId, warehouseId: transfer.sourceWarehouseId,
        quantity: -line.quantity, type: "transfer-out", sourceType: "stock-transfer",
        sourceId: transfer._id, unitCostMillis: source.averageCostMillis, actorId: user.id,
      }, session);
      await writeMovement({
        companyId: user.companyId, productId: line.productId, warehouseId: transfer.destinationWarehouseId,
        quantity: line.quantity, type: "transfer-in", sourceType: "stock-transfer",
        sourceId: transfer._id, unitCostMillis: source.averageCostMillis, actorId: user.id,
      }, session);
    }
    transfer.status = "completed";
    transfer.completedAt = new Date();
    await transfer.save({ session });
    return publicItem(transfer);
  });
}

export async function updateTransfer(user, id, body) {
  const values = inputObject(body, ["sourceWarehouseId", "source", "destinationWarehouseId", "destination", "lines", "productId", "product", "quantity"]);
  return withTransaction(async (session) => {
    const transfer = await findTenantRecord(StockTransfer, id, user.companyId, session);
    assert(transfer.status === "draft", 409, "INVALID_STATE", "Only draft transfers can be edited.");
    ensureWarehouseAccess(user, transfer.sourceWarehouseId);
    ensureWarehouseAccess(user, transfer.destinationWarehouseId);
    if (values.sourceWarehouseId || values.source) {
      transfer.sourceWarehouseId = (await ensureRelated(Warehouse, values.sourceWarehouseId || values.source, user.companyId, session))._id;
    }
    if (values.destinationWarehouseId || values.destination) {
      transfer.destinationWarehouseId = (await ensureRelated(Warehouse, values.destinationWarehouseId || values.destination, user.companyId, session))._id;
    }
    assert(String(transfer.sourceWarehouseId) !== String(transfer.destinationWarehouseId), 400, "INVALID_TRANSFER", "Source and destination warehouses must differ.");
    if (values.lines || values.product || values.productId) {
      const rawLines = values.lines || [{ productId: values.productId || values.product, quantity: values.quantity }];
      transfer.lines = await normalizeLines(rawLines, user.companyId, session);
    }
    await transfer.save({ session });
    return publicItem(transfer);
  });
}

export async function createInventoryCount(user, body) {
  const values = inputObject(body, ["warehouseId", "warehouse", "scheduledDate", "scheduled", "lines", "items"]);
  return withTransaction(async (session) => {
    const warehouse = await ensureRelated(Warehouse, values.warehouseId || values.warehouse, user.companyId, session);
    ensureWarehouseAccess(user, warehouse._id);
    const lines = [];
    const productRows = values.lines?.length
      ? values.lines
      : await Product.find({ companyId: user.companyId, active: true }).session(session);
    for (const row of productRows) {
      const product = row._id ? row : await ensureRelated(Product, row.productId || row.product, user.companyId, session);
      const stock = await getStock(user.companyId, product._id, warehouse._id, session);
      lines.push({ productId: product._id, expected: stock.onHand, counted: row.counted });
    }
    const reference = await nextReference(user.companyId, "CNT", session);
    const [count] = await InventoryCount.create([{
      companyId: user.companyId, reference, warehouseId: warehouse._id,
      scheduledDate: values.scheduledDate || values.scheduled, lines,
    }], { session });
    return publicItem(count);
  });
}

export async function updateInventoryCount(user, id, body) {
  const values = inputObject(body, ["warehouseId", "warehouse", "scheduledDate", "scheduled", "lines"]);
  return withTransaction(async (session) => {
    const count = await findTenantRecord(InventoryCount, id, user.companyId, session);
    assert(count.status === "draft", 409, "INVALID_STATE", "Only draft inventory counts can be edited.");
    ensureWarehouseAccess(user, count.warehouseId);
    if (values.warehouseId || values.warehouse) {
      const warehouse = await ensureRelated(Warehouse, values.warehouseId || values.warehouse, user.companyId, session);
      ensureWarehouseAccess(user, warehouse._id);
      count.warehouseId = warehouse._id;
    }
    if (values.scheduledDate || values.scheduled) count.scheduledDate = values.scheduledDate || values.scheduled;
    if (values.lines) {
      count.lines = [];
      for (const row of values.lines) {
        const product = await ensureRelated(Product, row.productId || row.product, user.companyId, session);
        const stock = await getStock(user.companyId, product._id, count.warehouseId, session);
        count.lines.push({ productId: product._id, expected: stock.onHand, counted: row.counted });
      }
    }
    await count.save({ session });
    return publicItem(count);
  });
}

export async function reconcileCount(user, id, body) {
  return withTransaction(async (session) => {
    const count = await findTenantRecord(InventoryCount, id, user.companyId, session);
    assert(count.status === "draft", 409, "INVALID_STATE", "Only draft counts can be reconciled.");
    ensureWarehouseAccess(user, count.warehouseId);
    if (body.lines) {
      for (const input of body.lines) {
        const product = await ensureRelated(Product, input.productId || input.product, user.companyId, session);
        const line = count.lines.find((candidate) => String(candidate.productId) === String(product._id));
        assert(line, 400, "COUNT_LINE_NOT_FOUND", "A counted product is not part of this inventory count.");
        line.counted = Number(input.counted);
      }
    }
    for (const line of count.lines) {
      assert(Number.isFinite(line.counted) && line.counted >= 0, 400, "COUNT_REQUIRED", "A non-negative counted quantity is required for every item.");
      const stock = await getStock(user.companyId, line.productId, count.warehouseId, session);
      const variance = line.counted - stock.onHand;
      assert(line.counted >= stock.reserved, 422, "STOCK_BELOW_RESERVED", "Counted stock cannot be lower than reserved quantity.");
      if (variance !== 0) {
        stock.onHand = line.counted;
        await stock.save({ session });
        await writeMovement({
          companyId: user.companyId, productId: line.productId, warehouseId: count.warehouseId,
          quantity: variance, type: "count", sourceType: "inventory-count",
          sourceId: count._id, unitCostMillis: stock.averageCostMillis, actorId: user.id,
        }, session);
      }
    }
    count.status = "reconciled";
    count.reconciledAt = new Date();
    await count.save({ session });
    return publicItem(count);
  });
}

export async function createSupplier(user, body) {
  const values = inputObject(body, ["name", "contact", "city", "email", "phone", "openingBalance", "balance"]);
  const openingBalanceMillis = toMillis(values.openingBalance ?? values.balance ?? 0, "openingBalance");
  const [supplier] = await Supplier.create([{
    ...values, companyId: user.companyId,
    openingBalanceMillis, payableBalanceMillis: openingBalanceMillis,
  }]);
  return publicItem(supplier);
}

export async function listSuppliers(user, query) {
  const result = await listRecords(Supplier, user, query, { searchFields: ["name", "contact", "city", "email"] });
  for (const supplier of result.items) {
    const [orders, receipts] = await Promise.all([
      PurchaseOrder.find({ companyId: user.companyId, supplierId: supplier._id }),
      GoodsReceipt.find({ companyId: user.companyId, supplierId: supplier._id, status: "validated" }),
    ]);
    supplier.orders = orders.length;
    supplier.totalPurchased = fromMillis(receipts.reduce((sum, receipt) => sum + receipt.lines.reduce((lineSum, line) => lineSum + line.quantity * line.unitPriceMillis, 0), 0));
    supplier.balance = supplier.payableBalance || 0;
    supplier.leadTime = null;
  }
  return result;
}

export async function createCustomer(user, body) {
  const values = inputObject(body, ["name", "contact", "city", "email", "phone", "openingBalance"]);
  const openingBalanceMillis = toMillis(values.openingBalance || 0, "openingBalance");
  const [customer] = await Customer.create([{
    ...values, companyId: user.companyId, openingBalanceMillis,
  }]);
  return publicItem(customer);
}

export async function listCustomers(user, query) {
  const result = await listRecords(Customer, user, query, { searchFields: ["name", "contact", "city", "email"] });
  for (const customer of result.items) {
    const [orders, invoices] = await Promise.all([
      CustomerOrder.countDocuments({ companyId: user.companyId, customerId: customer._id }),
      Invoice.find({ companyId: user.companyId, customerId: customer._id, status: { $in: ["validated", "partial", "overdue", "paid"] } }),
    ]);
    customer.orders = orders;
    customer.totalSales = fromMillis(invoices.reduce((sum, invoice) => sum + invoice.totalMillis, 0));
    customer.balance = fromMillis(invoices.reduce((sum, invoice) => sum + invoice.balanceMillis, 0)) + (customer.openingBalance || 0);
  }
  return result;
}

export async function createPurchaseOrder(user, body) {
  const values = inputObject(body, ["supplierId", "supplier", "warehouseId", "warehouse", "lines", "product", "productId", "quantity", "total", "taxRate", "expectedDeliveryDate"]);
  return withTransaction(async (session) => {
    const supplier = await ensureRelated(Supplier, values.supplierId || values.supplier, user.companyId, session);
    const warehouse = await ensureRelated(Warehouse, values.warehouseId || values.warehouse, user.companyId, session);
    ensureWarehouseAccess(user, warehouse._id);
    const inputLines = values.lines || (values.product || values.productId
      ? [{ productId: values.productId || values.product, quantity: values.quantity, unitPrice: values.total ? Number(values.total) / Number(values.quantity) : undefined, taxRate: values.taxRate }]
      : []);
    const lines = await normalizeLines(inputLines, user.companyId, session, await companyTaxRate(user.companyId, session), "purchaseCostMillis");
    const totals = sumLines(lines);
    const reference = await nextReference(user.companyId, "PO", session);
    const [order] = await PurchaseOrder.create([{
      companyId: user.companyId, reference, supplierId: supplier._id,
      warehouseId: warehouse._id, lines, ...totals, expectedDeliveryDate: values.expectedDeliveryDate, status: "draft",
      audit: [audit(user.id, "created")],
    }], { session });
    return publicItem(order);
  });
}

export async function updatePurchaseOrder(user, id, body) {
  const values = inputObject(body, ["supplierId", "supplier", "warehouseId", "warehouse", "lines", "expectedDeliveryDate"]);
  return withTransaction(async (session) => {
    const order = await findTenantRecord(PurchaseOrder, id, user.companyId, session);
    assert(order.status === "draft", 409, "INVALID_STATE", "Only draft purchase orders can be edited.");
    ensureWarehouseAccess(user, order.warehouseId);
    if (values.supplierId || values.supplier) {
      order.supplierId = (await ensureRelated(Supplier, values.supplierId || values.supplier, user.companyId, session))._id;
    }
    if (values.warehouseId || values.warehouse) {
      const warehouse = await ensureRelated(Warehouse, values.warehouseId || values.warehouse, user.companyId, session);
      ensureWarehouseAccess(user, warehouse._id);
      order.warehouseId = warehouse._id;
    }
    if (values.lines) {
      order.lines = await normalizeLines(values.lines, user.companyId, session, await companyTaxRate(user.companyId, session), "purchaseCostMillis");
      Object.assign(order, sumLines(order.lines));
    }
    if (values.expectedDeliveryDate !== undefined) order.expectedDeliveryDate = values.expectedDeliveryDate;
    order.audit.push(audit(user.id, "updated"));
    await order.save({ session });
    return publicItem(order);
  });
}

export async function transitionPurchaseOrder(user, id, action, note = "") {
  return withTransaction(async (session) => {
    const order = await findTenantRecord(PurchaseOrder, id, user.companyId, session);
    const transitions = {
      submit: { from: ["draft"], to: "submitted" },
      approve: { from: ["submitted"], to: "approved" },
      reject: { from: ["submitted"], to: "rejected" },
      cancel: { from: ["draft", "submitted", "approved"], to: "cancelled" },
    };
    const transition = transitions[action];
    assert(transition, 400, "INVALID_ACTION", "Unsupported purchase-order action.");
    assert(transition.from.includes(order.status), 409, "INVALID_STATE", `Cannot ${action} a ${order.status} purchase order.`);
    if (action === "approve" || action === "reject") {
      assert(["Admin", "Manager"].includes(user.role), 403, "FORBIDDEN", "Only a manager or administrator can approve or reject purchase orders.");
    }
    if (action === "reject") assert(note.trim().length > 0, 400, "REJECTION_REASON_REQUIRED", "A rejection reason is required.");
    order.status = transition.to;
    if (action === "approve") {
      order.approvedBy = user.id;
      order.approvedAt = new Date();
    }
    if (action === "reject") order.rejectionReason = note.trim();
    order.audit.push(audit(user.id, action, note));
    await order.save({ session });
    return publicItem(order);
  });
}

export async function createGoodsReceipt(user, body) {
  const values = inputObject(body, ["purchaseOrderId", "purchaseOrder", "lines", "productId", "product", "quantity", "items", "supplier", "warehouse"]);
  return withTransaction(async (session) => {
    const order = await ensureRelated(PurchaseOrder, values.purchaseOrderId || values.purchaseOrder, user.companyId, session);
    assert(["approved", "partially_received"].includes(order.status), 409, "INVALID_STATE", "Receipts require an approved purchase order.");
    ensureWarehouseAccess(user, order.warehouseId);
    if (values.supplier) {
      const supplier = await ensureRelated(Supplier, values.supplier, user.companyId, session);
      assert(String(supplier._id) === String(order.supplierId), 422, "SUPPLIER_MISMATCH", "The receipt supplier does not match the purchase order.");
    }
    if (values.warehouse) {
      const warehouse = await ensureRelated(Warehouse, values.warehouse, user.companyId, session);
      assert(String(warehouse._id) === String(order.warehouseId), 422, "WAREHOUSE_MISMATCH", "The receipt warehouse does not match the purchase order.");
    }
    const receiptLines = values.lines || (values.product || values.productId
      ? [{ productId: values.productId || values.product, quantity: values.quantity }]
      : []);
    const lines = await normalizeLines(receiptLines, user.companyId, session, 0, "purchaseCostMillis");
    for (const line of lines) {
      const poLine = order.lines.find((candidate) => String(candidate.productId) === String(line.productId));
      assert(poLine, 422, "UNORDERED_PRODUCT", "A receipt line is not included in the purchase order.");
      line.quantityReceived = line.quantity;
      const discountMillis = Math.round(poLine.discountMillis * Math.min(line.quantity, poLine.quantity) / poLine.quantity);
      const calculated = calculateLine({
        quantity: line.quantity,
        unitPrice: fromMillis(poLine.unitPriceMillis),
        discount: fromMillis(discountMillis),
        taxRate: poLine.taxRate,
      });
      line.discountMillis = calculated.discountMillis;
      line.taxRate = calculated.taxRate;
      line.subtotalMillis = calculated.subtotalMillis;
      line.taxMillis = calculated.taxMillis;
      line.totalMillis = calculated.totalMillis;
    }
    const reference = await nextReference(user.companyId, "GR", session);
    const [receipt] = await GoodsReceipt.create([{
      companyId: user.companyId, reference, purchaseOrderId: order._id,
      supplierId: order.supplierId, warehouseId: order.warehouseId,
      lines, audit: [audit(user.id, "created")],
    }], { session });
    return publicItem(receipt);
  });
}

export async function updateGoodsReceipt(user, id, body) {
  const values = inputObject(body, ["lines", "productId", "product", "quantity"]);
  return withTransaction(async (session) => {
    const receipt = await findTenantRecord(GoodsReceipt, id, user.companyId, session);
    assert(receipt.status === "draft", 409, "INVALID_STATE", "Only draft receipts can be edited.");
    ensureWarehouseAccess(user, receipt.warehouseId);
    const order = await findTenantRecord(PurchaseOrder, receipt.purchaseOrderId, user.companyId, session);
    const rawLines = values.lines || (values.product || values.productId
      ? [{ productId: values.productId || values.product, quantity: values.quantity }]
      : null);
    if (rawLines) {
      const lines = await normalizeLines(rawLines, user.companyId, session, 0, "purchaseCostMillis");
      for (const line of lines) {
        assert(order.lines.some((poLine) => String(poLine.productId) === String(line.productId)), 422, "UNORDERED_PRODUCT", "A receipt line is not included in the purchase order.");
        line.quantityReceived = line.quantity;
      }
      receipt.lines = lines;
    }
    await receipt.save({ session });
    return publicItem(receipt);
  });
}

export async function validateGoodsReceipt(user, id, body = {}) {
  return withTransaction(async (session) => {
    const receipt = await findTenantRecord(GoodsReceipt, id, user.companyId, session);
    assert(receipt.status === "draft", 409, "INVALID_STATE", "This goods receipt has already been validated.");
    ensureWarehouseAccess(user, receipt.warehouseId);
    const order = await findTenantRecord(PurchaseOrder, receipt.purchaseOrderId, user.companyId, session);
    let hasOverReceipt = false;
    const plannedQuantities = new Map();
    for (const line of receipt.lines) {
      const poLine = order.lines.find((candidate) => String(candidate.productId) === String(line.productId));
      assert(poLine, 422, "UNORDERED_PRODUCT", "A receipt line is not included in the purchase order.");
      const plannedQuantity = (plannedQuantities.get(String(line.productId)) || 0) + line.quantity;
      plannedQuantities.set(String(line.productId), plannedQuantity);
      if (poLine.quantityReceived + plannedQuantity > poLine.quantity) hasOverReceipt = true;
    }
    if (hasOverReceipt) {
      assert(body.approveOverReceipt === true && ["Admin", "Manager"].includes(user.role),
        422, "OVER_RECEIPT_APPROVAL_REQUIRED", "Over-receipt requires explicit approval by a manager or administrator.");
    }
    let receivedValueMillis = 0;
    for (const line of receipt.lines) {
      const poLine = order.lines.find((candidate) => String(candidate.productId) === String(line.productId));
      const product = await Product.findOne({ _id: line.productId, companyId: user.companyId }).session(session);
      const stock = await getStock(user.companyId, line.productId, receipt.warehouseId, session);
      const oldQuantity = stock.onHand;
      stock.onHand += line.quantity;
      const discountedUnitCost = Math.max(0, poLine.unitPriceMillis - Math.round(poLine.discountMillis / poLine.quantity));
      stock.averageCostMillis = weightedAverageCost(oldQuantity, stock.averageCostMillis, line.quantity, discountedUnitCost);
      await stock.save({ session });
      const previousReceived = poLine.quantityReceived;
      poLine.quantityReceived += line.quantity;
      const payablePerUnitMillis = Math.round(poLine.totalMillis / poLine.quantity);
      const previousWithinOrder = Math.min(previousReceived, poLine.quantity);
      const currentWithinOrder = Math.min(poLine.quantityReceived, poLine.quantity);
      const withinOrderAmount = Math.round(poLine.totalMillis * currentWithinOrder / poLine.quantity)
        - Math.round(poLine.totalMillis * previousWithinOrder / poLine.quantity);
      const previouslyOver = Math.max(0, previousReceived - poLine.quantity);
      const currentlyOver = Math.max(0, poLine.quantityReceived - poLine.quantity);
      const overOrderAmount = (currentlyOver - previouslyOver) * payablePerUnitMillis;
      const receiptAmountMillis = withinOrderAmount + overOrderAmount;
      poLine.amountReceivedMillis += receiptAmountMillis;
      receivedValueMillis += receiptAmountMillis;
      line.totalMillis = receiptAmountMillis;
      await writeMovement({
        companyId: user.companyId, productId: line.productId, warehouseId: receipt.warehouseId,
        quantity: line.quantity, type: "receipt", sourceType: "goods-receipt",
        sourceId: receipt._id, unitCostMillis: discountedUnitCost, actorId: user.id,
      }, session);
      if (product && product.purchaseCostMillis !== stock.averageCostMillis) {
        product.purchaseCostMillis = stock.averageCostMillis;
        await product.save({ session });
      }
      if (product && stock.onHand <= product.minimum) {
        await queueBusinessNotification(user.companyId, {
          title: `Low stock: ${product.name}`,
          body: `${product.name} (${product.sku}) has ${stock.onHand} unit(s) on hand; minimum is ${product.minimum}.`,
          category: "inventory",
        }, session);
      }
    }
    const supplier = await Supplier.findOne({ _id: receipt.supplierId, companyId: user.companyId }).session(session);
    supplier.payableBalanceMillis += receivedValueMillis;
    await supplier.save({ session });
    const allReceived = order.lines.every((line) => line.quantityReceived >= line.quantity);
    order.status = allReceived ? "received" : "partially_received";
    order.audit.push(audit(user.id, "receipt-validated", receipt.reference));
    await order.save({ session });
    receipt.status = "validated";
    receipt.validatedAt = new Date();
    receipt.validatedBy = user.id;
    if (hasOverReceipt) receipt.overReceiptApprovedBy = user.id;
    receipt.audit.push(audit(user.id, "validated", hasOverReceipt ? "Over-receipt exception approved" : ""));
    await receipt.save({ session });
    await queueBusinessNotification(user.companyId, {
      title: "Goods receipt validated",
      body: `Receipt ${receipt.reference} for purchase order ${order.reference} was validated.`,
      category: "purchasing",
    }, session);
    return publicItem(receipt);
  });
}

export async function createQuotation(user, body) {
  const values = inputObject(body, ["customerId", "customer", "lines", "validUntil", "product", "productId", "quantity", "total"]);
  return withTransaction(async (session) => {
    const customer = await ensureRelated(Customer, values.customerId || values.customer, user.companyId, session);
    const inputLines = values.lines || (values.product || values.productId
      ? [{ productId: values.productId || values.product, quantity: values.quantity, unitPrice: values.total ? Number(values.total) / Number(values.quantity) : undefined }]
      : []);
    const lines = await normalizeLines(inputLines, user.companyId, session, await companyTaxRate(user.companyId, session));
    const totals = sumLines(lines);
    const reference = await nextReference(user.companyId, "QT", session);
    const [quotation] = await Quotation.create([{
      companyId: user.companyId, reference, customerId: customer._id,
      lines, ...totals, validUntil: values.validUntil, status: "draft",
    }], { session });
    return publicItem(quotation);
  });
}

export async function updateQuotation(user, id, body) {
  const values = inputObject(body, ["customerId", "customer", "lines", "validUntil"]);
  return withTransaction(async (session) => {
    const quotation = await findTenantRecord(Quotation, id, user.companyId, session);
    assert(quotation.status === "draft", 409, "INVALID_STATE", "Only draft quotations can be edited.");
    if (values.customerId || values.customer) {
      quotation.customerId = (await ensureRelated(Customer, values.customerId || values.customer, user.companyId, session))._id;
    }
    if (values.lines) {
      quotation.lines = await normalizeLines(values.lines, user.companyId, session, await companyTaxRate(user.companyId, session));
      Object.assign(quotation, sumLines(quotation.lines));
    }
    if (values.validUntil !== undefined) quotation.validUntil = values.validUntil;
    await quotation.save({ session });
    return publicItem(quotation);
  });
}

export async function quotationAction(user, id, action) {
  return withTransaction(async (session) => {
    const quotation = await findTenantRecord(Quotation, id, user.companyId, session);
    const transitions = {
      send: { from: ["draft"], to: "sent" },
      accept: { from: ["sent"], to: "accepted" },
      reject: { from: ["sent"], to: "rejected" },
    };
    if (action === "convert") {
      assert(quotation.status === "accepted", 409, "INVALID_STATE", "Only accepted quotations can be converted.");
      assert(!quotation.convertedOrderId, 409, "ALREADY_CONVERTED", "This quotation has already been converted.");
      const warehouse = await Warehouse.findOne({ companyId: user.companyId, active: true }).session(session);
      assert(warehouse, 422, "WAREHOUSE_REQUIRED", "Create a warehouse before converting a quotation.");
      ensureWarehouseAccess(user, warehouse._id);
      const reference = await nextReference(user.companyId, "SO", session);
      const [order] = await CustomerOrder.create([{
        companyId: user.companyId, reference, customerId: quotation.customerId,
        quotationId: quotation._id, warehouseId: warehouse._id,
        lines: quotation.lines.map((line) => line.toObject()), subtotalMillis: quotation.subtotalMillis,
        taxMillis: quotation.taxMillis, totalMillis: quotation.totalMillis,
        status: "draft", audit: [audit(user.id, "created-from-quotation", quotation.reference)],
      }], { session });
      quotation.convertedOrderId = order._id;
      quotation.status = "converted";
      await quotation.save({ session });
      return publicItem(order);
    }
    const transition = transitions[action];
    assert(transition && transition.from.includes(quotation.status), 409, "INVALID_STATE", "This quotation cannot perform the requested action.");
    quotation.status = transition.to;
    await quotation.save({ session });
    return publicItem(quotation);
  });
}

export async function createCustomerOrder(user, body) {
  const values = inputObject(body, ["customerId", "customer", "quotationId", "quotation", "warehouseId", "warehouse", "lines", "product", "productId", "quantity", "total"]);
  return withTransaction(async (session) => {
    const customer = await ensureRelated(Customer, values.customerId || values.customer, user.companyId, session);
    const warehouse = await ensureRelated(Warehouse, values.warehouseId || values.warehouse, user.companyId, session);
    ensureWarehouseAccess(user, warehouse._id);
    let quotation;
    let lines;
    if (values.quotationId || values.quotation) {
      quotation = await ensureRelated(Quotation, values.quotationId || values.quotation, user.companyId, session);
      assert(quotation.status === "accepted" && !quotation.convertedOrderId, 409, "INVALID_QUOTATION", "Only an unconverted accepted quotation can create an order.");
      assert(String(quotation.customerId) === String(customer._id), 422, "CUSTOMER_MISMATCH", "Quotation and customer do not match.");
      lines = quotation.lines.map((line) => line.toObject());
    } else {
      const inputLines = values.lines || (values.product || values.productId
        ? [{ productId: values.productId || values.product, quantity: values.quantity, unitPrice: values.total ? Number(values.total) / Number(values.quantity) : undefined }]
        : []);
      lines = await normalizeLines(inputLines, user.companyId, session, await companyTaxRate(user.companyId, session));
    }
    const totals = sumLines(lines);
    const reference = await nextReference(user.companyId, "SO", session);
    const [order] = await CustomerOrder.create([{
      companyId: user.companyId, reference, customerId: customer._id,
      quotationId: quotation?._id, warehouseId: warehouse._id, lines, ...totals,
      status: "draft", audit: [audit(user.id, "created")],
    }], { session });
    if (quotation) {
      quotation.status = "converted";
      quotation.convertedOrderId = order._id;
      await quotation.save({ session });
    }
    return publicItem(order);
  });
}

export async function updateCustomerOrder(user, id, body) {
  const values = inputObject(body, ["customerId", "customer", "warehouseId", "warehouse", "lines"]);
  return withTransaction(async (session) => {
    const order = await findTenantRecord(CustomerOrder, id, user.companyId, session);
    assert(order.status === "draft", 409, "INVALID_STATE", "Only draft customer orders can be edited.");
    ensureWarehouseAccess(user, order.warehouseId);
    if (values.customerId || values.customer) {
      order.customerId = (await ensureRelated(Customer, values.customerId || values.customer, user.companyId, session))._id;
    }
    if (values.warehouseId || values.warehouse) {
      const warehouse = await ensureRelated(Warehouse, values.warehouseId || values.warehouse, user.companyId, session);
      ensureWarehouseAccess(user, warehouse._id);
      order.warehouseId = warehouse._id;
    }
    if (values.lines) {
      order.lines = await normalizeLines(values.lines, user.companyId, session, await companyTaxRate(user.companyId, session));
      Object.assign(order, sumLines(order.lines));
    }
    order.audit.push(audit(user.id, "updated"));
    await order.save({ session });
    return publicItem(order);
  });
}

export async function confirmOrder(user, id) {
  return withTransaction(async (session) => {
    const order = await findTenantRecord(CustomerOrder, id, user.companyId, session);
    assert(order.status === "draft", 409, "INVALID_STATE", "Only draft orders can be confirmed.");
    ensureWarehouseAccess(user, order.warehouseId);
    for (const line of order.lines) {
      const stock = await getStock(user.companyId, line.productId, order.warehouseId, session);
      assert(stock.onHand - stock.reserved >= line.quantity, 422, "INSUFFICIENT_STOCK", "Order cannot be confirmed because stock is unavailable.");
      stock.reserved += line.quantity;
      await stock.save({ session });
    }
    order.status = "confirmed";
    order.confirmedAt = new Date();
    order.audit.push(audit(user.id, "confirmed"));
    await order.save({ session });
    await queueBusinessNotification(user.companyId, {
      title: "Customer order confirmed",
      body: `Order ${order.reference} was confirmed and stock reserved.`,
      category: "sales",
    }, session);
    return publicItem(order);
  });
}

export async function cancelOrder(user, id) {
  return withTransaction(async (session) => {
    const order = await findTenantRecord(CustomerOrder, id, user.companyId, session);
    assert(["draft", "confirmed", "partially_delivered"].includes(order.status), 409, "INVALID_STATE", "This order cannot be cancelled.");
    ensureWarehouseAccess(user, order.warehouseId);
    if (order.status !== "draft") {
      for (const line of order.lines) {
        const remaining = line.quantity - line.quantityDelivered;
        const stock = await getStock(user.companyId, line.productId, order.warehouseId, session);
        assert(stock.reserved >= remaining, 409, "RESERVATION_MISMATCH", "Order reservation is inconsistent.");
        stock.reserved -= remaining;
        await stock.save({ session });
      }
    }
    order.status = "cancelled";
    order.audit.push(audit(user.id, "cancelled"));
    await order.save({ session });
    return publicItem(order);
  });
}

export async function createDelivery(user, body) {
  const values = inputObject(body, ["orderId", "order", "lines", "responsible", "driver", "customer", "warehouse", "product", "productId", "quantity"]);
  return withTransaction(async (session) => {
    const order = await ensureRelated(CustomerOrder, values.orderId || values.order, user.companyId, session);
    assert(["confirmed", "partially_delivered"].includes(order.status), 409, "INVALID_STATE", "Deliveries require a confirmed order.");
    ensureWarehouseAccess(user, order.warehouseId);
    if (values.customer) {
      const customer = await ensureRelated(Customer, values.customer, user.companyId, session);
      assert(String(customer._id) === String(order.customerId), 422, "CUSTOMER_MISMATCH", "The delivery customer does not match the order.");
    }
    if (values.warehouse) {
      const warehouse = await ensureRelated(Warehouse, values.warehouse, user.companyId, session);
      assert(String(warehouse._id) === String(order.warehouseId), 422, "WAREHOUSE_MISMATCH", "The delivery warehouse does not match the order.");
    }
    const deliveryLines = values.lines || (values.product || values.productId
      ? [{ productId: values.productId || values.product, quantity: values.quantity }]
      : []);
    const lines = await normalizeLines(deliveryLines.map((line) => ({ ...line, unitPrice: 0 })), user.companyId, session);
    for (const line of lines) {
      const orderLine = order.lines.find((candidate) => String(candidate.productId) === String(line.productId));
      assert(orderLine && orderLine.quantityDelivered + line.quantity <= orderLine.quantity, 422, "DELIVERY_EXCEEDS_ORDER", "Delivery quantity exceeds the order's remaining quantity.");
      line.unitPriceMillis = orderLine.unitPriceMillis;
      line.totalMillis = orderLine.totalMillis;
    }
    const reference = await nextReference(user.companyId, "DLV", session);
    const [delivery] = await Delivery.create([{
      companyId: user.companyId, reference, orderId: order._id,
      customerId: order.customerId, warehouseId: order.warehouseId,
      lines, responsible: values.responsible || values.driver || "",
    }], { session });
    return publicItem(delivery);
  });
}

export async function validateDelivery(user, id) {
  return withTransaction(async (session) => {
    const delivery = await findTenantRecord(Delivery, id, user.companyId, session);
    assert(delivery.status === "draft", 409, "INVALID_STATE", "This delivery has already been validated.");
    ensureWarehouseAccess(user, delivery.warehouseId);
    const order = await findTenantRecord(CustomerOrder, delivery.orderId, user.companyId, session);
    for (const line of delivery.lines) {
      const orderLine = order.lines.find((candidate) => String(candidate.productId) === String(line.productId));
      assert(orderLine && orderLine.quantityDelivered + line.quantity <= orderLine.quantity, 422, "DELIVERY_EXCEEDS_ORDER", "Delivery quantity exceeds the order's remaining quantity.");
      const stock = await getStock(user.companyId, line.productId, delivery.warehouseId, session);
      assert(stock.onHand >= line.quantity && stock.reserved >= line.quantity, 422, "STOCK_RESERVATION_MISMATCH", "There is not enough reserved stock to validate this delivery.");
      stock.onHand -= line.quantity;
      stock.reserved -= line.quantity;
      orderLine.quantityDelivered += line.quantity;
      await stock.save({ session });
      await writeMovement({
        companyId: user.companyId, productId: line.productId, warehouseId: delivery.warehouseId,
        quantity: -line.quantity, type: "delivery", sourceType: "delivery",
        sourceId: delivery._id, unitCostMillis: stock.averageCostMillis, actorId: user.id,
      }, session);
    }
    order.status = order.lines.every((line) => line.quantityDelivered >= line.quantity) ? "delivered" : "partially_delivered";
    order.audit.push(audit(user.id, "delivery-validated", delivery.reference));
    await order.save({ session });
    delivery.status = "validated";
    delivery.validatedAt = new Date();
    delivery.validatedBy = user.id;
    await delivery.save({ session });
    await queueBusinessNotification(user.companyId, {
      title: "Delivery validated",
      body: `Delivery ${delivery.reference} was validated for order ${order.reference}.`,
      category: "sales",
    }, session);
    return publicItem(delivery);
  });
}

export async function createInvoice(user, body) {
  const values = inputObject(body, ["customerId", "customer", "orderId", "order", "lines", "dueDate", "due", "total"]);
  return withTransaction(async (session) => {
    let customer;
    let lines;
    let order;
    if (values.orderId || values.order) {
      order = await ensureRelated(CustomerOrder, values.orderId || values.order, user.companyId, session);
      assert(["delivered", "partially_delivered"].includes(order.status), 422, "ORDER_NOT_DELIVERED", "An invoice can only be created from delivered order quantities.");
      customer = await findTenantRecord(Customer, order.customerId, user.companyId, session);
      lines = order.lines
        .filter((line) => line.quantityDelivered > line.quantityInvoiced)
        .map((line) => {
          const quantity = line.quantityDelivered - (line.quantityInvoiced || 0);
          const calculated = calculateLine({ quantity, unitPrice: fromMillis(line.unitPriceMillis), discount: 0, taxRate: line.taxRate });
          return {
            productId: line.productId,
            description: line.description,
            quantity,
            unitPriceMillis: line.unitPriceMillis,
            discountMillis: 0,
            taxRate: line.taxRate,
            subtotalMillis: calculated.subtotalMillis,
            taxMillis: calculated.taxMillis,
            totalMillis: calculated.totalMillis,
          };
        });
      assert(lines.length > 0, 409, "NOTHING_TO_INVOICE", "There are no uninvoiced delivered quantities.");
    } else {
      customer = await ensureRelated(Customer, values.customerId || values.customer, user.companyId, session);
      lines = await normalizeLines(values.lines, user.companyId, session, await companyTaxRate(user.companyId, session));
    }
    if (values.customerId || values.customer) {
      const requestedCustomer = await ensureRelated(Customer, values.customerId || values.customer, user.companyId, session);
      assert(String(requestedCustomer._id) === String(customer._id), 422, "CUSTOMER_MISMATCH", "The order and customer do not match.");
    }
    const totals = sumLines(lines);
    if (values.total !== undefined) {
      assert(toMillis(values.total, "total") === totals.totalMillis, 422, "TOTAL_MISMATCH", "Invoice totals are calculated from its lines and cannot be overridden.");
    }
    const settings = await CompanySettings.findOne({ companyId: user.companyId }).session(session);
    const reference = await nextReference(user.companyId, settings?.invoicePrefix || "INV", session);
    const [invoice] = await Invoice.create([{
      companyId: user.companyId, reference, customerId: customer._id, orderId: order?._id,
      lines, ...totals, balanceMillis: totals.totalMillis,
      dueDate: values.dueDate || values.due || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      status: "draft",
    }], { session });
    if (order) {
      for (const invoiceLine of lines) {
        const orderLine = order.lines.find((line) => String(line.productId) === String(invoiceLine.productId));
        orderLine.quantityInvoiced = (orderLine.quantityInvoiced || 0) + invoiceLine.quantity;
      }
      await order.save({ session });
    }
    return publicItem(invoice);
  });
}

export async function updateInvoice(user, id, body) {
  const values = inputObject(body, ["customerId", "customer", "lines", "dueDate", "due"]);
  return withTransaction(async (session) => {
    const invoice = await findTenantRecord(Invoice, id, user.companyId, session);
    assert(invoice.status === "draft", 409, "INVALID_STATE", "Only draft invoices can be edited.");
    if (values.dueDate || values.due) invoice.dueDate = values.dueDate || values.due;
    if (invoice.orderId) {
      assert(!values.lines && !values.customerId && !values.customer, 422, "ORDER_INVOICE_IMMUTABLE", "Order-derived invoice customer and lines cannot be changed.");
    } else {
      if (values.customerId || values.customer) {
        invoice.customerId = (await ensureRelated(Customer, values.customerId || values.customer, user.companyId, session))._id;
      }
      if (values.lines) {
        invoice.lines = await normalizeLines(values.lines, user.companyId, session, await companyTaxRate(user.companyId, session));
        Object.assign(invoice, sumLines(invoice.lines));
        invoice.balanceMillis = invoice.totalMillis;
      }
    }
    await invoice.save({ session });
    return publicItem(invoice);
  });
}

export async function validateInvoice(user, id) {
  return withTransaction(async (session) => {
    const invoice = await findTenantRecord(Invoice, id, user.companyId, session);
    assert(invoice.status === "draft", 409, "INVALID_STATE", "Only draft invoices can be validated.");
    invoice.status = "validated";
    invoice.validatedAt = new Date();
    invoice.balanceMillis = invoice.totalMillis;
    await invoice.save({ session });
    return publicItem(invoice);
  });
}

export async function cancelInvoice(user, id, body = {}) {
  return withTransaction(async (session) => {
    const invoice = await findTenantRecord(Invoice, id, user.companyId, session);
    assert(["draft", "validated"].includes(invoice.status), 409, "INVALID_STATE", "This invoice cannot be cancelled.");
    assert(invoice.paidMillis === 0, 422, "PAYMENT_EXISTS", "An invoice with payments cannot be cancelled; void payments first.");
    if (invoice.status === "validated") {
      assert(["Admin", "Manager", "Accountant"].includes(user.role), 403, "FORBIDDEN", "Only finance staff can cancel a validated invoice.");
      assert(String(body.reason || "").trim().length > 0, 400, "REASON_REQUIRED", "A cancellation reason is required.");
    }
    if (invoice.orderId) {
      const order = await findTenantRecord(CustomerOrder, invoice.orderId, user.companyId, session);
      for (const invoiceLine of invoice.lines) {
        const orderLine = order.lines.find((line) => String(line.productId) === String(invoiceLine.productId));
        assert(orderLine && orderLine.quantityInvoiced >= invoiceLine.quantity, 409, "INVOICE_ORDER_MISMATCH", "Invoice quantities do not match the linked order.");
        orderLine.quantityInvoiced -= invoiceLine.quantity;
      }
      await order.save({ session });
    }
    invoice.status = "cancelled";
    await invoice.save({ session });
    return publicItem(invoice);
  });
}

async function postPayment(user, input, direction) {
  const values = inputObject(input, ["customerId", "customer", "supplierId", "supplier", "invoiceId", "invoice", "payableReference", "reference", "amount", "method", "paidAt", "date"]);
  const amountMillis = toMillis(values.amount, "amount");
  assert(amountMillis > 0, 400, "INVALID_AMOUNT", "Payment amount must be greater than zero.");
  const paymentMethod = ({
    Cash: "cash",
    "Bank transfer": "bank_transfer",
    "Bank Transfer": "bank_transfer",
    Cheque: "cheque",
  })[values.method] || values.method;
  assert(["cash", "bank_transfer", "cheque"].includes(paymentMethod), 400, "INVALID_PAYMENT_METHOD", "Payment method must be cash, bank transfer, or cheque.");
  return withTransaction(async (session) => {
    let customer;
    let supplier;
    let invoice;
    if (direction === "receivable") {
      invoice = await ensureRelated(Invoice, values.invoiceId || values.invoice, user.companyId, session);
      assert(["validated", "partial", "overdue"].includes(invoice.status), 409, "INVALID_STATE", "Payments can only be posted to validated invoices.");
      assert(amountMillis <= invoice.balanceMillis, 422, "PAYMENT_EXCEEDS_BALANCE", "Payment exceeds the invoice's outstanding balance.");
      customer = await findTenantRecord(Customer, invoice.customerId, user.companyId, session);
      if (values.customerId || values.customer) {
        const requestedCustomer = await ensureRelated(Customer, values.customerId || values.customer, user.companyId, session);
        assert(String(requestedCustomer._id) === String(customer._id), 422, "CUSTOMER_MISMATCH", "The invoice and customer do not match.");
      }
      invoice.paidMillis += amountMillis;
      invoice.balanceMillis -= amountMillis;
      invoice.status = invoice.balanceMillis === 0 ? "paid" : "partial";
      await invoice.save({ session });
    } else {
      supplier = await ensureRelated(Supplier, values.supplierId || values.supplier, user.companyId, session);
      if (values.reference || values.payableReference) {
        const purchaseOrder = await ensureRelated(PurchaseOrder, values.payableReference || values.reference, user.companyId, session);
        assert(String(purchaseOrder.supplierId) === String(supplier._id), 422, "SUPPLIER_MISMATCH", "The payable reference does not belong to this supplier.");
      }
      assert(amountMillis <= supplier.payableBalanceMillis, 422, "PAYMENT_EXCEEDS_BALANCE", "Payment exceeds the supplier's outstanding payable balance.");
      supplier.payableBalanceMillis -= amountMillis;
      await supplier.save({ session });
    }
    const reference = await nextReference(user.companyId, direction === "receivable" ? "RCV" : "PAY", session);
    const [payment] = await Payment.create([{
      companyId: user.companyId, reference, direction,
      customerId: customer?._id, supplierId: supplier?._id,
      invoiceId: invoice?._id, payableReference: values.payableReference || values.reference || "",
      amountMillis, method: paymentMethod, paidAt: values.paidAt || values.date || new Date(),
      actorId: user.id, status: "posted",
    }], { session });
    await queueBusinessNotification(user.companyId, {
      title: direction === "receivable" ? "Customer payment recorded" : "Supplier payment recorded",
      body: `Payment ${reference} for ${fromMillis(amountMillis)} TND was recorded.`,
      category: "finance",
    }, session);
    return publicItem(payment);
  });
}

export function recordCustomerPayment(user, body) {
  return postPayment(user, body, "receivable");
}

export function recordSupplierPayment(user, body) {
  return postPayment(user, body, "payable");
}

export async function voidPayment(user, id, body) {
  assert(["Admin", "Manager", "Accountant"].includes(user.role), 403, "FORBIDDEN", "Only finance staff can void a posted payment.");
  assert(String(body.reason || "").trim().length >= 3, 400, "REASON_REQUIRED", "A reason is required to void a payment.");
  return withTransaction(async (session) => {
    const payment = await findTenantRecord(Payment, id, user.companyId, session);
    assert(payment.status === "posted", 409, "INVALID_STATE", "This payment is already voided.");
    if (payment.direction === "receivable") {
      const invoice = await findTenantRecord(Invoice, payment.invoiceId, user.companyId, session);
      invoice.paidMillis -= payment.amountMillis;
      invoice.balanceMillis += payment.amountMillis;
      invoice.status = invoice.paidMillis > 0 ? "partial" : "validated";
      await invoice.save({ session });
    } else {
      const supplier = await findTenantRecord(Supplier, payment.supplierId, user.companyId, session);
      supplier.payableBalanceMillis += payment.amountMillis;
      await supplier.save({ session });
    }
    payment.status = "voided";
    payment.voidedAt = new Date();
    payment.voidedBy = user.id;
    payment.voidReason = String(body.reason).trim();
    await payment.save({ session });
    return publicItem(payment);
  });
}

export async function listInvoices(user, query) {
  const result = await listRecords(Invoice, user, query, { searchFields: ["reference"], populate: ["customerId"] });
  for (const invoice of result.items) {
    invoice.total = invoice.total || 0;
    invoice.paid = invoice.paid || 0;
    invoice.balance = invoice.balance || 0;
    invoice.customer = invoice.customerId?.name || "";
    if (invoice.status === "validated" && new Date(invoice.dueDate) < new Date() && invoice.balance > 0) invoice.status = "overdue";
  }
  return result;
}

export async function listPayments(user, query, direction) {
  const extra = direction ? { direction } : {};
  return listRecords(Payment, user, query, {
    searchFields: ["reference", "payableReference"],
    populate: ["customerId", "supplierId", "invoiceId"],
    extra,
  });
}

export async function financialOverview(user, query) {
  const dateFilter = dateRange(query, "paidAt");
  const [invoices, customerPayments, supplierPayments] = await Promise.all([
    Invoice.find({ companyId: user.companyId, status: { $in: ["validated", "partial", "overdue", "paid"] } }),
    Payment.find({ companyId: user.companyId, direction: "receivable", status: "posted", ...dateFilter }),
    Payment.find({ companyId: user.companyId, direction: "payable", status: "posted", ...dateFilter }),
  ]);
  return {
    receivables: fromMillis(invoices.reduce((sum, item) => sum + item.balanceMillis, 0)),
    collected: fromMillis(customerPayments.reduce((sum, item) => sum + item.amountMillis, 0)),
    supplierOutflow: fromMillis(supplierPayments.reduce((sum, item) => sum + item.amountMillis, 0)),
    invoiceCount: invoices.length,
    monthly: await monthlyFinancialSeries(user.companyId),
  };
}

async function monthlyFinancialSeries(companyId) {
  const start = new Date();
  start.setMonth(start.getMonth() - 5, 1);
  start.setHours(0, 0, 0, 0);
  const payments = await Payment.find({ companyId, status: "posted", paidAt: { $gte: start } });
  const result = [];
  for (let offset = 5; offset >= 0; offset--) {
    const date = new Date();
    date.setMonth(date.getMonth() - offset, 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const monthPayments = payments.filter((payment) => {
      const paymentDate = new Date(payment.paidAt);
      return paymentDate.getFullYear() === date.getFullYear() && paymentDate.getMonth() === date.getMonth();
    });
    result.push({
      month: date.toLocaleString("en", { month: "short" }),
      period: key,
      sales: fromMillis(monthPayments.filter((payment) => payment.direction === "receivable").reduce((sum, payment) => sum + payment.amountMillis, 0)),
      purchases: fromMillis(monthPayments.filter((payment) => payment.direction === "payable").reduce((sum, payment) => sum + payment.amountMillis, 0)),
    });
  }
  return result;
}

async function monthlyTradeSeries(companyId) {
  const start = new Date();
  start.setMonth(start.getMonth() - 5, 1);
  start.setHours(0, 0, 0, 0);
  const [invoices, receipts] = await Promise.all([
    Invoice.find({ companyId, status: { $in: ["validated", "partial", "paid", "overdue"] }, validatedAt: { $gte: start } }),
    GoodsReceipt.find({ companyId, status: "validated", validatedAt: { $gte: start } }),
  ]);
  const result = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const date = new Date();
    date.setMonth(date.getMonth() - offset, 1);
    const monthRecords = (dateValue) => {
      const recordDate = new Date(dateValue);
      return recordDate.getFullYear() === date.getFullYear() && recordDate.getMonth() === date.getMonth();
    };
    const monthlyInvoices = invoices.filter((invoice) => monthRecords(invoice.validatedAt));
    const monthlyReceipts = receipts.filter((receipt) => monthRecords(receipt.validatedAt));
    result.push({
      month: date.toLocaleString("en", { month: "short" }),
      sales: fromMillis(monthlyInvoices.reduce((sum, invoice) => sum + invoice.totalMillis, 0)),
      purchases: fromMillis(monthlyReceipts.reduce((sum, receipt) => sum + receipt.lines.reduce((lineSum, line) => lineSum + line.quantity * line.unitPriceMillis, 0), 0)),
    });
  }
  return result;
}

export async function dashboard(user) {
  const companyId = user.companyId;
  const [
    productCount, customerCount, supplierCount, lowStockProducts,
    stocks, openOrders, invoices, recentOrders, recentMovements,
  ] = await Promise.all([
    Product.countDocuments({ companyId, active: true }),
    Customer.countDocuments({ companyId, active: true }),
    Supplier.countDocuments({ companyId, active: true }),
    Product.find({ companyId, active: true }).sort({ name: 1 }),
    Stock.find({ companyId, ...(hasWarehouseScope(user) ? { warehouseId: { $in: user.warehouseIds } } : {}) }),
    CustomerOrder.countDocuments({
      companyId, status: { $in: ["confirmed", "partially_delivered"] },
      ...(hasWarehouseScope(user) ? { warehouseId: { $in: user.warehouseIds } } : {}),
    }),
    Invoice.find({ companyId, status: { $in: ["validated", "partial", "overdue"] } }),
    CustomerOrder.find({
      companyId, ...(hasWarehouseScope(user) ? { warehouseId: { $in: user.warehouseIds } } : {}),
    }).sort({ createdAt: -1 }).limit(5).populate("customerId"),
    StockMovement.find({
      companyId, ...(hasWarehouseScope(user) ? { warehouseId: { $in: user.warehouseIds } } : {}),
    }).sort({ createdAt: -1 }).limit(5).populate("productId warehouseId"),
  ]);
  const stockByProduct = new Map();
  for (const stock of stocks) stockByProduct.set(String(stock.productId), (stockByProduct.get(String(stock.productId)) || 0) + stock.onHand);
  const lowStock = lowStockProducts.map((product) => ({
    id: String(product._id),
    name: product.name,
    sku: product.sku,
    stock: stockByProduct.get(String(product._id)) || 0,
    minimum: product.minimum,
  })).filter((product) => product.stock <= product.minimum).slice(0, 10);
  const totalUnits = stocks.reduce((sum, stock) => sum + stock.onHand, 0);
  const totalStockValueMillis = stocks.reduce((sum, stock) => sum + stock.onHand * stock.averageCostMillis, 0);
  const [series, monthInvoices] = await Promise.all([
    monthlyTradeSeries(companyId),
    Invoice.find({
      companyId,
      status: { $in: ["validated", "partial", "paid", "overdue"] },
      validatedAt: { $gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1) },
    }).populate({ path: "lines.productId", populate: { path: "categoryId" } }),
  ]);
  const categorySales = new Map();
  for (const invoice of monthInvoices) {
    for (const line of invoice.lines) {
      const categoryName = line.productId?.categoryId?.name || "Uncategorized";
      categorySales.set(categoryName, (categorySales.get(categoryName) || 0) + (line.totalMillis || 0));
    }
  }
  const totalCategorySales = [...categorySales.values()].reduce((sum, value) => sum + value, 0);
  const categoryMix = [...categorySales.entries()].map(([name, value]) => ({
    name,
    value: totalCategorySales ? Math.round(value * 100 / totalCategorySales) : 0,
    sales: fromMillis(value),
  }));
  return {
    stats: {
      totalProducts: productCount,
      totalCustomers: customerCount,
      totalSuppliers: supplierCount,
      totalStockValue: fromMillis(totalStockValueMillis),
      unitsOnHand: totalUnits,
      openOrders,
      outstandingInvoices: fromMillis(invoices.reduce((sum, invoice) => sum + invoice.balanceMillis, 0)),
      lowStockCount: lowStock.length,
    },
    sales: series[series.length - 1]?.sales || 0,
    recentOrders: publicList(recentOrders),
    lowStock,
    recentMovements: publicList(recentMovements),
    monthly: series,
    categoryMix,
    recentTransactions: publicList(recentMovements),
  };
}

function dateRange(query, field = "createdAt") {
  const filter = {};
  if (query.from || query.to) {
    filter[field] = {};
    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(`${query.to}T23:59:59.999Z`) : null;
    assert((!from || !Number.isNaN(from.getTime())) && (!to || !Number.isNaN(to.getTime())), 400, "INVALID_DATE", "Date filters must be valid dates.");
    assert(!from || !to || from <= to, 400, "INVALID_DATE_RANGE", "The from date must not be after the to date.");
    if (from) filter[field].$gte = from;
    if (to) filter[field].$lte = to;
  }
  return filter;
}

export async function salesReport(user, query) {
  const invoices = await Invoice.find({
    companyId: user.companyId,
    status: { $in: ["validated", "partial", "paid", "overdue"] },
    ...dateRange(query, "validatedAt"),
  }).populate("customerId").populate("lines.productId");
  const grouped = new Map();
  for (const invoice of invoices) {
    const customer = invoice.customerId;
    const key = String(customer?._id || "unknown");
    const row = grouped.get(key) || { customer: customer?.name || "Unknown", orderIds: new Set(), revenueMillis: 0, units: 0, products: new Map() };
    if (invoice.orderId) row.orderIds.add(String(invoice.orderId));
    row.revenueMillis += invoice.totalMillis || 0;
    for (const line of invoice.lines) {
      row.units += line.quantity;
      const productName = line.productId?.name || line.description;
      const previous = row.products.get(productName) || { units: 0, salesMillis: 0 };
      previous.units += line.quantity;
      previous.salesMillis += line.totalMillis || 0;
      row.products.set(productName, previous);
    }
    grouped.set(key, row);
  }
  const items = [...grouped.values()].map((row) => ({
    customer: row.customer,
    orders: row.orderIds.size,
    orderCount: row.orderIds.size,
    revenue: fromMillis(row.revenueMillis),
    units: row.units,
    topProduct: [...row.products.entries()].sort((a, b) => b[1].units - a[1].units)[0]?.[0] || "",
    productSales: fromMillis([...row.products.values()].reduce((sum, product) => sum + product.salesMillis, 0)),
  })).map((row) => ({ ...row, product: row.topProduct, sales: row.productSales }))
    .sort((a, b) => b.revenue - a.revenue);
  const { page, pageSize, skip } = getPagination(query);
  return { items: items.slice(skip, skip + pageSize), pagination: paginationResult(page, pageSize, items.length) };
}

export async function purchasesReport(user, query) {
  const receipts = await GoodsReceipt.find({
    companyId: user.companyId, status: "validated",
    ...dateRange(query, "validatedAt"),
  }).populate("supplierId").populate("purchaseOrderId");
  const scopedReceipts = await populateTenant(GoodsReceipt, receipts, ["supplierId", "purchaseOrderId"], user.companyId);
  const grouped = new Map();
  for (const receipt of scopedReceipts) {
    const supplier = receipt.supplierId;
    const key = String(supplier?._id || "unknown");
    const row = grouped.get(key) || { supplier: supplier?.name || "Unknown", orders: new Map(), spendMillis: 0 };
    const orderId = String(receipt.purchaseOrderId?._id || receipt.purchaseOrderId);
    const previousReceipt = row.orders.get(orderId);
    if (!previousReceipt || receipt.validatedAt > previousReceipt.validatedAt) {
      row.orders.set(orderId, {
        order: receipt.purchaseOrderId,
        validatedAt: receipt.validatedAt,
      });
    }
    row.spendMillis += receipt.lines.reduce((sum, line) => sum + line.totalMillis, 0);
    grouped.set(key, row);
  }
  const items = [...grouped.values()].map((row) => {
    const completed = [...row.orders.values()].filter((item) => item.order?.status === "received");
    const leadTimes = completed.map((item) => Math.max(0, (item.validatedAt - item.order.createdAt) / 86400000));
    const onTimeEligible = completed.filter((item) => item.order.expectedDeliveryDate);
    const onTime = onTimeEligible.filter((item) => item.validatedAt <= item.order.expectedDeliveryDate).length;
    return {
      supplier: row.supplier,
      orders: row.orders.size,
      orderCount: row.orders.size,
      spend: fromMillis(row.spendMillis),
      averageLeadTime: leadTimes.length ? Number((leadTimes.reduce((sum, days) => sum + days, 0) / leadTimes.length).toFixed(1)) : null,
      onTimeRate: onTimeEligible.length ? Number((onTime * 100 / onTimeEligible.length).toFixed(1)) : null,
    };
  }).sort((a, b) => b.spend - a.spend);
  const { page, pageSize, skip } = getPagination(query);
  return { items: items.slice(skip, skip + pageSize), pagination: paginationResult(page, pageSize, items.length) };
}

export async function inventoryReport(user, query) {
  if (query.warehouseId) {
    assert(isObjectId(query.warehouseId), 400, "INVALID_FILTER", "warehouseId must be a valid record identifier.");
  }
  const filter = scopeFilter(user, query.warehouseId && isObjectId(query.warehouseId) ? { warehouseId: query.warehouseId } : {});
  if (hasWarehouseScope(user) && !query.warehouseId) filter.warehouseId = { $in: user.warehouseIds };
  const stocks = await Stock.find(filter).populate({ path: "productId", populate: { path: "categoryId" } }).populate("warehouseId");
  const categories = new Map();
  const products = stocks.map((stock) => {
    const category = stock.productId?.categoryId?.name || "Uncategorized";
    const value = stock.onHand * stock.averageCostMillis;
    const row = categories.get(category) || { category, onHand: 0, reserved: 0, stockValueMillis: 0, lowStockProducts: new Set() };
    row.onHand += stock.onHand;
    row.reserved += stock.reserved;
    row.stockValueMillis += value;
    if (stock.onHand <= (stock.productId?.minimum || 0)) row.lowStockProducts.add(String(stock.productId?._id));
    categories.set(category, row);
    return {
      product: stock.productId?.name || "",
      sku: stock.productId?.sku || "",
      category,
      warehouse: stock.warehouseId?.name || "",
      onHand: stock.onHand,
      reserved: stock.reserved,
      available: stock.onHand - stock.reserved,
      stockValue: fromMillis(value),
    };
  });
  const categoryItems = [...categories.values()].map((row) => ({
    category: row.category,
    onHand: row.onHand,
    reserved: row.reserved,
    lowStock: row.lowStockProducts.size,
    lowStockSkus: row.lowStockProducts.size,
    stockValue: fromMillis(row.stockValueMillis),
  })).sort((a, b) => b.stockValue - a.stockValue);
  const { page, pageSize, skip } = getPagination(query);
  return {
    items: categoryItems.slice(skip, skip + pageSize),
    products,
    pagination: paginationResult(page, pageSize, categoryItems.length),
  };
}

export async function agingReport(user, query) {
  const asOf = query.asOf ? new Date(query.asOf) : new Date();
  assert(!Number.isNaN(asOf.getTime()), 400, "INVALID_DATE", "asOf must be a valid date.");
  const invoices = await Invoice.find({
    companyId: user.companyId,
    status: { $in: ["validated", "partial", "overdue"] },
    balanceMillis: { $gt: 0 },
  }).populate("customerId");
  const grouped = new Map();
  for (const invoice of invoices) {
    const customerId = String(invoice.customerId?._id);
    const row = grouped.get(customerId) || {
      customer: invoice.customerId?.name || "Unknown",
      currentMillis: 0, days31To60Millis: 0, days61To90Millis: 0, over90Millis: 0,
    };
    const daysOverdue = Math.max(0, Math.floor((asOf - new Date(invoice.dueDate)) / 86400000));
    const bucket = daysOverdue <= 30 ? "currentMillis"
      : daysOverdue <= 60 ? "days31To60Millis"
        : daysOverdue <= 90 ? "days61To90Millis" : "over90Millis";
    row[bucket] += invoice.balanceMillis;
    grouped.set(customerId, row);
  }
  const items = [...grouped.values()].map((row) => ({
    customer: row.customer,
    days0To30: fromMillis(row.currentMillis),
    days31To60: fromMillis(row.days31To60Millis),
    days61To90: fromMillis(row.days61To90Millis),
    over90: fromMillis(row.over90Millis),
    total: fromMillis(row.currentMillis + row.days31To60Millis + row.days61To90Millis + row.over90Millis),
  }));
  const { page, pageSize, skip } = getPagination(query);
  return { items: items.slice(skip, skip + pageSize), pagination: paginationResult(page, pageSize, items.length) };
}

export async function paymentsReport(user, query) {
  const { page, pageSize, skip } = getPagination(query);
  const filter = {
    companyId: user.companyId,
    status: "posted",
    ...dateRange(query, "paidAt"),
  };
  if (query.direction) {
    assert(["receivable", "payable"].includes(query.direction), 400, "INVALID_DIRECTION", "direction must be receivable or payable.");
    filter.direction = query.direction;
  }
  const [documents, total] = await Promise.all([
    Payment.find(filter).sort({ paidAt: -1 }).skip(skip).limit(pageSize).populate("customerId supplierId invoiceId"),
    Payment.countDocuments(filter),
  ]);
  const populated = await populateTenant(Payment, documents, ["customerId", "supplierId", "invoiceId"], user.companyId);
  return { items: publicList(populated), pagination: paginationResult(page, pageSize, total) };
}

export async function listMovements(user, query) {
  return listRecords(StockMovement, user, query, {
    searchFields: ["reference", "sourceType", "note"],
    populate: ["productId", "warehouseId", "actorId"],
    warehouseScoped: true,
  });
}

export async function getCompanySettings(user) {
  const [company, settings] = await Promise.all([
    Company.findById(user.companyId),
    CompanySettings.findOne({ companyId: user.companyId }),
  ]);
  assert(company && settings, 404, "COMPANY_NOT_FOUND", "Company settings were not found.");
  return {
    company: company.name,
    taxId: company.taxId,
    address: company.address,
    phone: company.phone,
    email: company.financeEmail,
    currency: settings.currency,
    vat: String(settings.vatRate),
    invoicePrefix: settings.invoicePrefix,
    notes: "",
    notificationPreferences: settings.notificationPreferences,
    allowOverReceipt: settings.allowOverReceipt,
  };
}

export async function updateCompanySettings(user, body) {
  assert(["Admin", "Manager"].includes(user.role), 403, "FORBIDDEN", "Only an administrator or manager can update company settings.");
  const values = inputObject(body, ["company", "name", "taxId", "address", "phone", "email", "currency", "vat", "vatRate", "invoicePrefix", "allowOverReceipt", "notificationPreferences", "notes"]);
  const company = await Company.findById(user.companyId);
  const settings = await CompanySettings.findOne({ companyId: user.companyId });
  assert(company && settings, 404, "COMPANY_NOT_FOUND", "Company settings were not found.");
  if (values.company || values.name) company.name = values.company || values.name;
  if (values.taxId !== undefined) company.taxId = values.taxId;
  if (values.address !== undefined) company.address = values.address;
  if (values.phone !== undefined) company.phone = values.phone;
  if (values.email !== undefined) company.financeEmail = values.email.toLowerCase();
  if (values.currency !== undefined) {
    assert(["TND", "TND - Tunisian Dinar"].includes(values.currency), 400, "INVALID_CURRENCY", "STOCKERP currently supports TND only.");
    settings.currency = "TND";
  }
  if (values.vat !== undefined || values.vatRate !== undefined) settings.vatRate = Number(values.vatRate ?? values.vat);
  if (values.invoicePrefix !== undefined) settings.invoicePrefix = values.invoicePrefix;
  if (values.allowOverReceipt !== undefined) settings.allowOverReceipt = Boolean(values.allowOverReceipt);
  if (values.notificationPreferences) {
    const allowedPreferences = ["inApp", "email", "lowStock", "payments", "deliveries"];
    const unexpectedPreferences = Object.keys(values.notificationPreferences).filter((key) => !allowedPreferences.includes(key));
    assert(unexpectedPreferences.length === 0, 400, "UNKNOWN_NOTIFICATION_PREFERENCE", "One or more notification preferences are unsupported.");
    assert(Object.values(values.notificationPreferences).every((value) => typeof value === "boolean"), 400, "INVALID_NOTIFICATION_PREFERENCE", "Notification preferences must be boolean.");
    settings.notificationPreferences = { ...settings.notificationPreferences.toObject(), ...values.notificationPreferences };
  }
  await Promise.all([company.save(), settings.save()]);
  return getCompanySettings(user);
}

export async function listUsers(user, query) {
  return listRecords(User, user, query, { searchFields: ["name", "email"] });
}

export async function createUser(user, body) {
  assert(user.role === "Admin", 403, "FORBIDDEN", "Only an administrator can create company users.");
  const values = inputObject(body, ["name", "email", "password", "role", "warehouseIds"]);
  assert(typeof values.name === "string" && values.name.trim().length >= 2, 400, "INVALID_NAME", "A user name of at least two characters is required.");
  assert(typeof values.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email), 400, "INVALID_EMAIL", "A valid email address is required.");
  assert(typeof values.password === "string" && values.password.length >= 10 && values.password.length <= 128, 400, "INVALID_PASSWORD", "Password must contain 10 to 128 characters.");
  assert(["Admin", "Manager", "Accountant", "Sales", "Warehouse"].includes(values.role), 400, "INVALID_ROLE", "Role is not supported.");
  assert(Array.isArray(values.warehouseIds || []), 400, "INVALID_WAREHOUSES", "warehouseIds must be an array.");
  const bcrypt = await import("bcryptjs");
  const passwordHash = await bcrypt.default.hash(values.password, 12);
  for (const warehouseId of values.warehouseIds || []) await findTenantRecord(Warehouse, warehouseId, user.companyId);
  const [created] = await User.create([{
    companyId: user.companyId, name: values.name, email: values.email.toLowerCase(),
    passwordHash, role: values.role, warehouseIds: values.warehouseIds || [],
    emailVerifiedAt: new Date(),
  }]);
  return {
    id: String(created._id),
    name: created.name,
    email: created.email,
    role: created.role,
    companyId: String(created.companyId),
    active: created.active,
    warehouseIds: created.warehouseIds.map(String),
  };
}

export async function updateUser(user, id, body) {
  assert(user.role === "Admin", 403, "FORBIDDEN", "Only an administrator can update company users.");
  const values = inputObject(body, ["name", "role", "warehouseIds", "active"]);
  const target = await findTenantRecord(User, id, user.companyId);
  if (String(target._id) === user.id) {
    assert(values.role === undefined || values.role === "Admin", 403, "SELF_ROLE_CHANGE", "You cannot remove your own administrator role.");
    assert(values.active !== false, 403, "SELF_DEACTIVATION", "You cannot deactivate your own account.");
  }
  if (target.role === "Admin" && values.active === false && target.active) {
    const activeAdmins = await User.countDocuments({ companyId: user.companyId, role: "Admin", active: true });
    assert(activeAdmins > 1, 409, "LAST_ADMIN", "The company's last active administrator cannot be deactivated.");
  }
  if (values.role) assert(["Admin", "Manager", "Accountant", "Sales", "Warehouse"].includes(values.role), 400, "INVALID_ROLE", "Role is not supported.");
  if (values.warehouseIds) for (const warehouseId of values.warehouseIds) await findTenantRecord(Warehouse, warehouseId, user.companyId);
  Object.assign(target, values);
  await target.save();
  return publicItem(target);
}

export async function listRoles(user) {
  const roles = await Role.find({ companyId: user.companyId }).sort({ name: 1 });
  return { items: publicList(roles) };
}

export async function updateRole(user, id, body) {
  assert(user.role === "Admin", 403, "FORBIDDEN", "Only an administrator can change role permissions.");
  const role = await findTenantRecord(Role, id, user.companyId);
  const values = inputObject(body, ["permissions"]);
  assert(Array.isArray(values.permissions) && values.permissions.every((value) => typeof value === "string"), 400, "INVALID_PERMISSIONS", "permissions must be an array of strings.");
  role.permissions = values.permissions;
  await role.save();
  return publicItem(role);
}

export async function listNotifications(user, query) {
  return listRecords(Notification, user, query, {
    searchFields: ["title", "body", "category"],
    extra: { $or: [{ userId: user.id }, { userId: null }] },
  });
}

export async function notificationPreferences(user) {
  const settings = await CompanySettings.findOne({ companyId: user.companyId });
  return settings?.notificationPreferences || {};
}

export async function updateNotificationPreferences(user, preferences) {
  assert(user.role === "Admin" || user.role === "Manager", 403, "FORBIDDEN", "Only an administrator or manager can update notification preferences.");
  const settings = await CompanySettings.findOne({ companyId: user.companyId });
  assert(settings, 404, "COMPANY_NOT_FOUND", "Company settings were not found.");
  settings.notificationPreferences = { ...settings.notificationPreferences.toObject(), ...preferences };
  await settings.save();
  return settings.notificationPreferences;
}

export async function markNotificationRead(user, id, read = true) {
  const notification = await Notification.findOne({
    _id: id, companyId: user.companyId, $or: [{ userId: user.id }, { userId: null }],
  });
  assert(notification, 404, "NOTIFICATION_NOT_FOUND", "Notification not found.");
  notification.readAt = read ? new Date() : null;
  await notification.save();
  return publicItem(notification);
}

export async function markAllNotificationsRead(user) {
  await Notification.updateMany({
    companyId: user.companyId, readAt: null, $or: [{ userId: user.id }, { userId: null }],
  }, { $set: { readAt: new Date() } });
  return { message: "All notifications marked as read." };
}

export async function notifyCompany(user, { title, body, category, email = false }) {
  const notification = await Notification.create([{
    companyId: user.companyId, title, body, category, userId: user.id,
  }]).then(([created]) => created);
  if (email) {
    const preferences = await notificationPreferences(user);
    const recipient = await User.findById(user.id);
    if (preferences.email && recipient?.email) {
      const { sendEmail } = await import("../../services/email.service.js");
      await sendEmail({ to: recipient.email, subject: `STOCKERP: ${title}`, text: body });
    }
  }
  return publicItem(notification);
}
