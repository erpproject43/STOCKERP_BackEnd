import mongoose from "mongoose";

const { Schema, model } = mongoose;
const objectId = Schema.Types.ObjectId;
const options = { timestamps: true, strict: true, versionKey: false };

// 0 = illimité pour les limites
const planSchema = new Schema({
  name: { type: String, required: true, trim: true, unique: true },
  description: { type: String, trim: true, default: "" },
  priceMillis: { type: Number, min: 0, required: true },
  period: { type: String, enum: ["monthly", "yearly"], default: "monthly" },
  features: [{ type: String, trim: true }],
  maxUsers: { type: Number, min: 0, default: 0 },
  maxWarehouses: { type: Number, min: 0, default: 0 },
  maxProducts: { type: Number, min: 0, default: 0 },
  active: { type: Boolean, default: true },
}, options);

const subscriptionSchema = new Schema({
  companyId: { type: objectId, ref: "Company", required: true, index: true },
  planId: { type: objectId, ref: "Plan", required: true },
  status: { type: String, enum: ["pending", "active", "expired", "cancelled"], default: "pending" },
  startDate: Date,
  endDate: Date,
  autoRenew: { type: Boolean, default: true },
  cancelledAt: Date,
}, options);
subscriptionSchema.index({ companyId: 1, status: 1, endDate: 1 });

const subscriptionPaymentSchema = new Schema({
  companyId: { type: objectId, ref: "Company", required: true, index: true },
  subscriptionId: { type: objectId, ref: "Subscription", required: true },
  reference: { type: String, required: true, unique: true },
  amountMillis: { type: Number, min: 0, required: true },
  method: { type: String, enum: ["cash", "bank_transfer", "cheque"], required: true },
  status: { type: String, enum: ["pending", "paid", "rejected"], default: "pending" },
  paidAt: Date,
  validatedBy: { type: objectId, ref: "User" },
  rejectionReason: String,
}, options);
subscriptionPaymentSchema.index({ companyId: 1, createdAt: -1 });

export const Plan = mongoose.models.Plan || model("Plan", planSchema);
export const Subscription = mongoose.models.Subscription || model("Subscription", subscriptionSchema);
export const SubscriptionPayment = mongoose.models.SubscriptionPayment || model("SubscriptionPayment", subscriptionPaymentSchema);