import mongoose from "mongoose";

const { Schema, model } = mongoose;
const objectId = Schema.Types.ObjectId;

const invitationSchema = new Schema({
  // null pour une invitation Manager : l'entreprise est créée à l'acceptation
  companyId: { type: objectId, ref: "Company", default: null, index: true },
  email: { type: String, required: true, trim: true, lowercase: true },
  role: { type: String, enum: ["Manager", "Accountant", "Sales", "Warehouse", "Purchase"], required: true },
  tokenHash: { type: String, required: true, unique: true, select: false },
  invitedBy: { type: objectId, ref: "User", required: true },
  status: { type: String, enum: ["pending", "accepted", "expired", "cancelled"], default: "pending" },
  expiresAt: { type: Date, required: true },
  acceptedAt: Date,
}, { timestamps: true, versionKey: false });

// Une seule invitation en attente par email
invitationSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { status: "pending" } });

export const Invitation = mongoose.models.Invitation || model("Invitation", invitationSchema);
