import mongoose from "mongoose";

const { Schema, model } = mongoose;
const objectId = Schema.Types.ObjectId;
const options = { timestamps: true, versionKey: false };
const money = { type: Number, min: 0, required: true }; // en millimes

export const FEATURES = ["inventory", "purchasing", "sales", "finance", "reports", "multi_warehouse"];

const planSchema = new Schema({
  name: { type: String, required: true, trim: true, unique: true },
  priceMonthlyMillis: money,
  priceYearlyMillis: money,
  features: [{ type: String, enum: FEATURES }],
  maxUsers: { type: Number, min: 1, default: null }, // null = illimité
  maxWarehouses: { type: Number, min: 1, default: null },
  active: { type: Boolean, default: true },
}, options);

const subscriptionSchema = new Schema({
  companyId: { type: objectId, ref: "Company", required: true },
  planId: { type: objectId, ref: "Plan", required: true },
  cycle: { type: String, enum: ["monthly", "yearly"], required: true },
  priceMillis: money,
  startsAt: { type: Date, required: true },
  endsAt: { type: Date, required: true },
  status: { type: String, enum: ["active", "cancelled"], default: "active" },
}, options);
// un seul abonnement non annulé par entreprise
subscriptionSchema.index({ companyId: 1 }, { unique: true, partialFilterExpression: { status: "active" } });

const subscriptionPaymentSchema = new Schema({
  subscriptionId: { type: objectId, ref: "Subscription", required: true, index: true },
  companyId: { type: objectId, ref: "Company", required: true },
  amountMillis: { type: Number, min: 1, required: true },
  method: { type: String, enum: ["cash", "bank_transfer", "cheque"], required: true },
  reference: { type: String, trim: true, default: "" },
  paidAt: { type: Date, default: Date.now },
  recordedBy: { type: objectId, ref: "User", required: true },
}, options);

const activityLogSchema = new Schema({
  actorId: { type: objectId, ref: "User", required: true },
  companyId: { type: objectId, ref: "Company", default: null },
  method: String,
  path: String,
  status: Number,
}, options);
activityLogSchema.index({ createdAt: -1 });

const errorLogSchema = new Schema({
  message: String,
  stack: String,
  method: String,
  path: String,
  userId: { type: objectId, ref: "User" },
}, options);
errorLogSchema.index({ createdAt: -1 });

const supportTicketSchema = new Schema({
  companyId: { type: objectId, ref: "Company", required: true, index: true },
  createdBy: { type: objectId, ref: "User", required: true },
  subject: { type: String, required: true, trim: true, maxlength: 200 },
  message: { type: String, required: true, trim: true, maxlength: 5000 },
  status: { type: String, enum: ["open", "in_progress", "closed"], default: "open" },
  reply: { type: String, trim: true, default: "" },
}, options);

const make = (name, schema) => mongoose.models[name] || model(name, schema);
export const Plan = make("Plan", planSchema);
export const Subscription = make("Subscription", subscriptionSchema);
export const SubscriptionPayment = make("SubscriptionPayment", subscriptionPaymentSchema);
export const ActivityLog = make("ActivityLog", activityLogSchema);
export const ErrorLog = make("ErrorLog", errorLogSchema);
export const SupportTicket = make("SupportTicket", supportTicketSchema);
