import mongoose from "mongoose";

const { Schema, model } = mongoose;
const objectId = Schema.Types.ObjectId;

const schema = new Schema({
  companyId: { type: objectId, ref: "Company", required: true, index: true },
  productId: { type: objectId, ref: "Product", required: true },
  warehouseId: { type: objectId, ref: "Warehouse", required: true },
  quantity: { type: Number, required: true }, // écart : positif ou négatif
  reason: { type: String, required: true, trim: true, maxlength: 500 },
  status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
  requestedBy: { type: objectId, ref: "User", required: true },
  reviewedBy: { type: objectId, ref: "User" },
  reviewedAt: Date,
}, { timestamps: true, versionKey: false });

export const StockAdjustment = mongoose.models.StockAdjustment || model("StockAdjustment", schema);
