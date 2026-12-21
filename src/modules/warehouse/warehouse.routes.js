import { Router } from "express";
import { authenticate, authorize } from "../../middleware/auth.js";
import { Delivery, GoodsReceipt } from "../../models/index.js";
import { moduleErrors } from "../admin/http.js";
import { loadWarehouseScope } from "./common.js";
import catalog from "./catalog.routes.js";
import counts from "./counts.routes.js";
import deliveries from "./deliveries.routes.js";
import receipts from "./receipts.routes.js";
import transfers from "./transfers.routes.js";

// sans ces champs, Mongoose les ignorerait sans message
for (const [Model, field] of [[GoodsReceipt, "orderLineId"], [GoodsReceipt, "damagedQuantity"], [Delivery, "unavailableQuantity"], [Delivery, "note"]]) {
  if (!Model.schema.path("lines").schema.path(field)) {
    throw new Error(`models/index.js : ajoutez le champ "${field}" dans lineSchema`);
  }
}

const router = Router();
router.use(authenticate, authorize("Warehouse", "Manager"), loadWarehouseScope);
router.use(catalog, receipts, deliveries, counts, transfers);
router.use(moduleErrors);
export default router;
