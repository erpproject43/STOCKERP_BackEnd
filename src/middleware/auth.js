import jwt from "jsonwebtoken";
import { User, Company } from "../models/index.js";

export async function authenticate(req, res, next) {
  try {
    const [type, token] = (req.headers.authorization || "").split(" ");
    if (type !== "Bearer" || !token) return res.status(401).json({ message: "Non authentifié" });
    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
    } catch {
      return res.status(401).json({ message: "Token invalide ou expiré" });
    }
    const user = await User.findById(payload.sub);
    if (!user || !user.active || user.tokenVersion !== payload.v) {
      return res.status(401).json({ message: "Session invalide" });
    }
    if (user.companyId && !(await Company.exists({ _id: user.companyId, status: "active" }))) {
      return res.status(403).json({ message: "Entreprise suspendue" });
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export const authorize = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : res.status(403).json({ message: "Accès refusé" });
