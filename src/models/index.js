import mongoose from "mongoose";

const { Schema, model } = mongoose;
const objectId = Schema.Types.ObjectId;
const companyField = { type: objectId, ref: "Company", required: true, index: true };
const baseOptions = { timestamps: true, strict: true, versionKey: false };

const companySchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 160 },
  taxId: { type: String, trim: true, default: "" },
  address: { type: String, trim: true, default: "" },
  phone: { type: String, trim: true, default: "" },
  logoUrl: { type: String, trim: true, default: "" },

  financeEmail: { type: String, trim: true, lowercase: true, default: "" },
  status: { type: String, enum: ["active", "suspended"], default: "active" },
}, baseOptions);

const userSchema = new Schema({
companyId: { ...companyField, required: function () { return this.role !== "Admin"; } },  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, trim: true, lowercase: true, unique: true },
  phone: { type: String, trim: true, default: "" },
  passwordHash: { type: String, required: true, select: false },
role: { type: String, enum: ["Admin", "Manager", "Accountant", "Sales", "Warehouse", "Purchase"], default: "Sales" },  warehouseIds: [{ type: objectId, ref: "Warehouse" }],
  active: { type: Boolean, default: true },
  tokenVersion: { type: Number, default: 0 },
  emailVerifiedAt: { type: Date, default: null },
  verificationCodeHash: { type: String, select: false },
  verificationExpiresAt: { type: Date, select: false },
  passwordResetHash: { type: String, select: false },
  passwordResetExpiresAt: { type: Date, select: false },
  refreshTokenHash: { type: String, select: false },
  refreshTokenExpiresAt: { type: Date, select: false },
}, baseOptions);
userSchema.index({ companyId: 1, role: 1, active: 1 });

const roleSchema = new Schema({
  companyId: { ...companyField, required: false },
  name: { type: String, required: true, trim: true },
  permissions: [{ type: String }],
  system: { type: Boolean, default: false },
}, baseOptions);
roleSchema.index({ companyId: 1, name: 1 }, { unique: true, partialFilterExpression: { companyId: { $exists: true } } });

const settingsSchema = new Schema({
  companyId: { ...companyField, unique: true },
  currency: { type: String, default: "TND", enum: ["TND"] },
  vatRate: { type: Number, min: 0, max: 100, default: 19 },
  invoicePrefix: { type: String, default: "INV" },
  purchasePrefix: { type: String, default: "PO" },
  notificationPreferences: {
    inApp: { type: Boolean, default: true },
    email: { type: Boolean, default: true },
    lowStock: { type: Boolean, default: true },
    payments: { type: Boolean, default: true },
    deliveries: { type: Boolean, default: false },
  },
  allowOverReceipt: { type: Boolean, default: false },
}, baseOptions);

const warehouseSchema = new Schema({
  companyId: companyField,
  name: { type: String, required: true, trim: true },
  code: { type: String, trim: true, uppercase: true },
  city: { type: String, trim: true, default: "" },
  manager: { type: String, trim: true, default: "" },
  capacity: { type: Number, min: 0, default: 0 },
  active: { type: Boolean, default: true },
}, baseOptions);
warehouseSchema.index({ companyId: 1, name: 1 }, { unique: true });

const categorySchema = new Schema({
  companyId: companyField,
  name: { type: String, required: true, trim: true },
  code: { type: String, required: true, trim: true, uppercase: true },
  active: { type: Boolean, default: true },
  description: { type: String, trim: true, default: "" },
parentId: { type: objectId, ref: "Category", default: null },
}, baseOptions);
categorySchema.index({ companyId: 1, code: 1 }, { unique: true });

const productSchema = new Schema({
  companyId: companyField,
  name: { type: String, required: true, trim: true },
  sku: { type: String, required: true, trim: true, uppercase: true },
  barcode: { type: String, trim: true, default: "" },
  categoryId: { type: objectId, ref: "Category", required: true },
  purchaseCostMillis: { type: Number, min: 0, default: 0 },
  sellingPriceMillis: { type: Number, min: 0, required: true },
  minimum: { type: Number, min: 0, default: 0 },
  unit: { type: String, trim: true, default: "unit" },
  active: { type: Boolean, default: true },
  description: { type: String, trim: true, default: "" },
imageUrl: { type: String, trim: true, default: "" },
}, baseOptions);
productSchema.index({ companyId: 1, sku: 1 }, { unique: true });
productSchema.index({ companyId: 1, barcode: 1 }, { unique: true, partialFilterExpression: { barcode: { $type: "string", $gt: "" } } });
productSchema.index({ companyId: 1, name: "text", sku: "text", barcode: "text" });

const stockSchema = new Schema({
  companyId: companyField,
  productId: { type: objectId, ref: "Product", required: true },
  warehouseId: { type: objectId, ref: "Warehouse", required: true },
  onHand: { type: Number, min: 0, default: 0 },
  reserved: { type: Number, min: 0, default: 0 },
  averageCostMillis: { type: Number, min: 0, default: 0 },
}, baseOptions);
stockSchema.index({ companyId: 1, productId: 1, warehouseId: 1 }, { unique: true });

const stockMovementSchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true },
  productId: { type: objectId, ref: "Product", required: true },
  warehouseId: { type: objectId, ref: "Warehouse", required: true },
  quantity: { type: Number, required: true },
  type: { type: String, enum: ["opening", "receipt", "delivery", "adjustment", "transfer-in", "transfer-out", "count"], required: true },
  sourceType: { type: String, required: true },
  sourceId: { type: objectId },
  unitCostMillis: { type: Number, min: 0, default: 0 },
  note: { type: String, trim: true, default: "" },
  actorId: { type: objectId, ref: "User", required: true },
}, baseOptions);
stockMovementSchema.index({ companyId: 1, createdAt: -1 });
stockMovementSchema.index({ companyId: 1, productId: 1, createdAt: -1 });

const supplierSchema = new Schema({
  companyId: companyField,
  name: { type: String, required: true, trim: true },
  contact: { type: String, trim: true, default: "" },
  city: { type: String, trim: true, default: "" },
  email: { type: String, trim: true, lowercase: true, default: "" },
  phone: { type: String, trim: true, default: "" },
  openingBalanceMillis: { type: Number, min: 0, default: 0 },
  payableBalanceMillis: { type: Number, min: 0, default: 0 },
  active: { type: Boolean, default: true },
}, baseOptions);
supplierSchema.index({ companyId: 1, name: 1 });

const lineSchema = new Schema({
  productId: { type: objectId, ref: "Product", required: true },
  description: { type: String, trim: true, default: "" },
  quantity: { type: Number, min: 0, required: true },
  quantityReceived: { type: Number, min: 0, default: 0 },
  quantityDelivered: { type: Number, min: 0, default: 0 },
  quantityInvoiced: { type: Number, min: 0, default: 0 },
  amountReceivedMillis: { type: Number, min: 0, default: 0 },
  unitPriceMillis: { type: Number, min: 0, required: true },
  discountMillis: { type: Number, min: 0, default: 0 },
  taxRate: { type: Number, min: 0, max: 100, default: 0 },
  subtotalMillis: { type: Number, min: 0, default: 0 },
  taxMillis: { type: Number, min: 0, default: 0 },
  totalMillis: { type: Number, min: 0, default: 0 },
    orderLineId: { type: objectId },
  damagedQuantity: { type: Number, min: 0, default: 0 },
  unavailableQuantity: { type: Number, min: 0, default: 0 },
  note: { type: String, trim: true, default: "" },
}, { _id: true });

const purchaseOrderSchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true, unique: true },
  supplierId: { type: objectId, ref: "Supplier", required: true },
  warehouseId: { type: objectId, ref: "Warehouse", required: true },
  lines: { type: [lineSchema], validate: (v) => v.length > 0 },
  subtotalMillis: { type: Number, default: 0 },
  taxMillis: { type: Number, default: 0 },
  totalMillis: { type: Number, default: 0 },
  expectedDeliveryDate: Date,
  status: { type: String, enum: ["draft", "submitted", "approved", "rejected", "partially_received", "received", "cancelled"], default: "draft" },
  approvedBy: { type: objectId, ref: "User" },
  approvedAt: Date,
  rejectionReason: String,
  audit: [{ actorId: objectId, action: String, at: Date, note: String }],
}, baseOptions);
purchaseOrderSchema.index({ companyId: 1, createdAt: -1 });

const goodsReceiptSchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true, unique: true },
  purchaseOrderId: { type: objectId, ref: "PurchaseOrder", required: true },
  supplierId: { type: objectId, ref: "Supplier", required: true },
  warehouseId: { type: objectId, ref: "Warehouse", required: true },
  lines: { type: [lineSchema], validate: (v) => v.length > 0 },
  status: { type: String, enum: ["draft", "validated"], default: "draft" },
  validatedAt: Date,
  validatedBy: { type: objectId, ref: "User" },
  overReceiptApprovedBy: { type: objectId, ref: "User" },
  audit: [{ actorId: objectId, action: String, at: Date, note: String }],
}, baseOptions);
goodsReceiptSchema.index({ companyId: 1, purchaseOrderId: 1 });

const customerSchema = new Schema({
  companyId: companyField,
  name: { type: String, required: true, trim: true },
  contact: { type: String, trim: true, default: "" },
  city: { type: String, trim: true, default: "" },
  email: { type: String, trim: true, lowercase: true, default: "" },
  phone: { type: String, trim: true, default: "" },
  openingBalanceMillis: { type: Number, min: 0, default: 0 },
  active: { type: Boolean, default: true },
}, baseOptions);
customerSchema.index({ companyId: 1, name: 1 });

const quotationSchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true, unique: true },
  customerId: { type: objectId, ref: "Customer", required: true },
  lines: { type: [lineSchema], validate: (v) => v.length > 0 },
  subtotalMillis: Number,
  taxMillis: Number,
  totalMillis: Number,
  validUntil: Date,
  status: { type: String, enum: ["draft", "sent", "accepted", "rejected", "converted", "expired"], default: "draft" },
  convertedOrderId: { type: objectId, ref: "CustomerOrder" },
}, baseOptions);

const customerOrderSchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true, unique: true },
  customerId: { type: objectId, ref: "Customer", required: true },
  quotationId: { type: objectId, ref: "Quotation" },
  warehouseId: { type: objectId, ref: "Warehouse", required: true },
  lines: { type: [lineSchema], validate: (v) => v.length > 0 },
  subtotalMillis: Number,
  taxMillis: Number,
  totalMillis: Number,
  status: { type: String, enum: ["draft", "confirmed", "partially_delivered", "delivered", "cancelled"], default: "draft" },
  confirmedAt: Date,
  audit: [{ actorId: objectId, action: String, at: Date, note: String }],
}, baseOptions);

const deliverySchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true, unique: true },
  orderId: { type: objectId, ref: "CustomerOrder", required: true },
  customerId: { type: objectId, ref: "Customer", required: true },
  warehouseId: { type: objectId, ref: "Warehouse", required: true },
  lines: { type: [lineSchema], validate: (v) => v.length > 0 },
  responsible: { type: String, trim: true, default: "" },
  status: { type: String, enum: ["draft", "validated"], default: "draft" },
  validatedAt: Date,
  validatedBy: { type: objectId, ref: "User" },
}, baseOptions);

const invoiceSchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true, unique: true },
  customerId: { type: objectId, ref: "Customer", required: true },
  orderId: { type: objectId, ref: "CustomerOrder" },
  lines: { type: [lineSchema], validate: (v) => v.length > 0 },
  subtotalMillis: Number,
  taxMillis: Number,
  totalMillis: Number,
  paidMillis: { type: Number, min: 0, default: 0 },
  balanceMillis: { type: Number, min: 0, default: 0 },
  issueDate: { type: Date, default: Date.now },
  dueDate: { type: Date, required: true },
  status: { type: String, enum: ["draft", "validated", "partial", "paid", "overdue", "cancelled"], default: "draft" },
  validatedAt: Date,
}, baseOptions);
invoiceSchema.index({ companyId: 1, status: 1, dueDate: 1 });

const paymentSchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true, unique: true },
  direction: { type: String, enum: ["receivable", "payable"], required: true },
  customerId: { type: objectId, ref: "Customer" },
  supplierId: { type: objectId, ref: "Supplier" },
  invoiceId: { type: objectId, ref: "Invoice" },
  payableReference: { type: String, default: "" },
  amountMillis: { type: Number, min: 1, required: true },
  method: { type: String, enum: ["cash", "bank_transfer", "cheque"], required: true },
  paidAt: { type: Date, default: Date.now },
  status: { type: String, enum: ["posted", "voided"], default: "posted" },
  actorId: { type: objectId, ref: "User", required: true },
  voidedAt: Date,
  voidedBy: { type: objectId, ref: "User" },
  voidReason: String,
}, baseOptions);
paymentSchema.index({ companyId: 1, direction: 1, paidAt: -1 });
paymentSchema.index({ companyId: 1, invoiceId: 1 });

const notificationSchema = new Schema({
  companyId: companyField,
  userId: { type: objectId, ref: "User" },
  title: { type: String, required: true },
  body: { type: String, default: "" },
  category: { type: String, default: "system" },
  relatedType: String,
  relatedId: objectId,
  readAt: Date,
}, baseOptions);
notificationSchema.index({ companyId: 1, userId: 1, createdAt: -1 });

const emailOutboxSchema = new Schema({
companyId: { ...companyField, required: false },  recipient: { type: String, required: true, trim: true, lowercase: true },
  subject: { type: String, required: true, maxlength: 200 },
  text: { type: String, required: true, maxlength: 10000 },
  status: { type: String, enum: ["pending", "sending", "sent", "failed"], default: "pending" },
  attempts: { type: Number, min: 0, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  lastError: { type: String, default: "" },
  sentAt: Date,
}, baseOptions);
emailOutboxSchema.index({ status: 1, nextAttemptAt: 1 });

const stockTransferSchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true, unique: true },
  sourceWarehouseId: { type: objectId, ref: "Warehouse", required: true },
  destinationWarehouseId: { type: objectId, ref: "Warehouse", required: true },
  lines: { type: [lineSchema], validate: (v) => v.length > 0 },
  status: { type: String, enum: ["draft", "completed", "cancelled"], default: "draft" },
  completedAt: Date,
}, baseOptions);

const inventoryCountSchema = new Schema({
  companyId: companyField,
  reference: { type: String, required: true, unique: true },
  warehouseId: { type: objectId, ref: "Warehouse", required: true },
  scheduledDate: Date,
  lines: { type: [new Schema({
    productId: { type: objectId, ref: "Product", required: true },
    expected: { type: Number, min: 0, default: 0 },
    counted: { type: Number, min: 0 },
  }, { _id: false })], default: [] },
  status: { type: String, enum: ["draft", "reconciled", "cancelled"], default: "draft" },
  reconciledAt: Date,
}, baseOptions);

const referenceSequenceSchema = new Schema({
  companyId: companyField,
  key: { type: String, required: true },
  value: { type: Number, default: 0 },
}, { versionKey: false });
referenceSequenceSchema.index({ companyId: 1, key: 1 }, { unique: true });

const schemas = {
  Company: companySchema,
  User: userSchema,
  Role: roleSchema,
  CompanySettings: settingsSchema,
  Warehouse: warehouseSchema,
  Category: categorySchema,
  Product: productSchema,
  Stock: stockSchema,
  StockMovement: stockMovementSchema,
  Supplier: supplierSchema,
  PurchaseOrder: purchaseOrderSchema,
  GoodsReceipt: goodsReceiptSchema,
  Customer: customerSchema,
  Quotation: quotationSchema,
  CustomerOrder: customerOrderSchema,
  Delivery: deliverySchema,
  Invoice: invoiceSchema,
  Payment: paymentSchema,
  Notification: notificationSchema,
  EmailOutbox: emailOutboxSchema,
  StockTransfer: stockTransferSchema,
  InventoryCount: inventoryCountSchema,
  ReferenceSequence: referenceSequenceSchema,
};

export const models = Object.fromEntries(
  Object.entries(schemas).map(([name, schema]) => [
    name,
    mongoose.models[name] || model(name, schema),
  ]),
);

export const {
  Company, User, Role, CompanySettings, Warehouse, Category, Product, Stock,
  StockMovement, Supplier, PurchaseOrder, GoodsReceipt, Customer, Quotation,
  CustomerOrder, Delivery, Invoice, Payment, Notification, EmailOutbox, StockTransfer,
  InventoryCount, ReferenceSequence,
} = models;
