import { Router } from "express";
import { authenticate, authorize } from "../../middleware/auth.js";
import { moduleErrors } from "../admin/http.js";
import catalog from "./catalog.routes.js";
import company from "./company.routes.js";
import reports from "./reports.routes.js";
import stock from "./stock.routes.js";
import users from "./users.routes.js";

const router = Router();
router.use(authenticate, authorize("Manager"));
router.use("/users", users);
router.use("/company", company);
router.use(catalog);
router.use(stock);
router.use(reports);
router.use(moduleErrors);
export default router;
