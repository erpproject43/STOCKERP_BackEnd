import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/environment.js";
import { authenticate } from "./middleware/auth.js";
import authRoutes from "./modules/auth/auth.routes.js";
import adminRoutes from "./modules/admin/admin.routes.js";
import supportRoutes from "./modules/support/support.routes.js";
// import erpRoutes from "./modules/erp/erp.routes.js";
import { errorHandler, notFound } from "./middleware/errors.js";
import managerRoutes from "./modules/manager/manager.routes.js";
import warehouseRoutes from "./modules/warehouse/warehouse.routes.js";

import { openapi } from "./docs/openapi.js";

const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({
  origin: env.CLIENT_URL,
  credentials: true,
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
}));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use(morgan(env.NODE_ENV === "production" ? "combined" : "dev"));

app.get("/health", (req, res) => res.status(200).json({ status: "ok" }));
app.get("/openapi.json", (req, res) => res.json(openapi));
app.use("/docs", swaggerUi.serve, swaggerUi.setup(openapi));
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/admin", adminRoutes);

app.use("/api/v1/support", supportRoutes);
app.use("/api/v1/manager", managerRoutes); 
app.use("/api/v1/warehouse", warehouseRoutes);
// app.use("/api/v1", authenticate, erpRoutes);
app.use("/api/v1", notFound);
app.use(errorHandler);

export default app;
