// Usage : ADMIN_EMAIL=... ADMIN_PASSWORD=... node --env-file=.env src/scripts/create-admin.js
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { User } from "../models/index.js";

const { MONGODB_URI, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (!MONGODB_URI || !ADMIN_EMAIL || (ADMIN_PASSWORD || "").length < 8) {
  console.error("MONGODB_URI, ADMIN_EMAIL et ADMIN_PASSWORD (8+ caractères) sont requis");
  process.exit(1);
}
await mongoose.connect(MONGODB_URI);
await User.create({
  name: "Super Admin",
  email: ADMIN_EMAIL,
  passwordHash: await bcrypt.hash(ADMIN_PASSWORD, 12),
  role: "Admin",
  emailVerifiedAt: new Date(),
});
console.log("Super Admin créé");
await mongoose.disconnect();
