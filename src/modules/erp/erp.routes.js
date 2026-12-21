// import { Router } from "express";
// import { z } from "zod";
// // import { requireRoles } from "../../middleware/auth.js";
// import { validate } from "../../middleware/validate.js";
// import {
//   Category, Customer, CustomerOrder, Delivery, GoodsReceipt, InventoryCount,
//   Invoice, Notification, Payment, Product, PurchaseOrder, Quotation, Role,
//   Stock, StockMovement, StockTransfer, Supplier, User, Warehouse,
// } from "../../models/index.js";
// import { ApiError, assert } from "../../utils/errors.js";
// import { fromMillis } from "../../utils/money.js";
// import * as erp from "./erp.service.js";

// const router = Router();
// const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
// const objectBody = validate(z.record(z.string(), z.unknown()).default({}));
// const readRoles = ["Admin", "Manager", "Accountant", "Sales", "Warehouse"];
// const adminRoles = ["Admin", "Manager"];

// function sendResult(handler, status = 200) {
//   return asyncRoute(async (req, res) => {
//     const result = await handler(req, res);
//     res.status(status).json(result?._id ? { item: result } : result);
//   });
// }

// function resource(path, Model, options = {}) {
//   const {
//     searchFields = [], populate = [], allowed = [], list, create, update, detail,
//     roles = readRoles, writeRoles = adminRoles, warehouseScoped = false,
//     warehouseFields = [], allowDelete = true,
//   } = options;

//   router.get(path, requireRoles(...roles), sendResult((req) => list
//     ? list(req.user, req.query)
//     : erp.listRecords(Model, req.user, req.query, { searchFields, populate, warehouseScoped, warehouseFields })));

//   router.get(`${path}/:id`, requireRoles(...roles), sendResult(async (req) => {
//     if (detail) return detail(req.user, req.params.id);
//     const record = await erp.findTenantRecord(Model, req.params.id, req.user.companyId);
//     if (warehouseScoped && erp.hasWarehouseScope(req.user) && record.warehouseId) {
//       assert(req.user.warehouseIds.includes(String(record.warehouseId)), 403, "WAREHOUSE_FORBIDDEN", "You do not have access to this warehouse.");
//     }
//     if (warehouseScoped && warehouseFields.length && erp.hasWarehouseScope(req.user)) {
//       const hasWarehouseAccess = warehouseFields.some((field) => req.user.warehouseIds.includes(String(record[field])));
//       assert(hasWarehouseAccess, 403, "WAREHOUSE_FORBIDDEN", "You do not have access to this warehouse.");
//     }
//     const populated = populate.length
//       ? await erp.populateTenant(Model, record, populate, req.user.companyId)
//       : record;
//     return { item: erp.publicItem(populated) };
//   }));

//   if (create || allowed.length) {
//     router.post(path, requireRoles(...writeRoles), objectBody, sendResult((req) => create
//       ? create(req.user, req.body)
//       : erp.createGeneric(Model, req.user, req.body, allowed), 201));
//   }
//   if (update || allowed.length) {
//     router.patch(`${path}/:id`, requireRoles(...writeRoles), objectBody, sendResult((req) => update
//       ? update(req.user, req.params.id, req.body)
//       : erp.updateGeneric(Model, req.user, req.params.id, req.body, allowed)));
//   }
//   if (allowDelete) {
//     router.delete(`${path}/:id`, requireRoles(...writeRoles), sendResult((req) => erp.archiveGeneric(Model, req.user, req.params.id)));
//   }
// }

// function action(path, roles, handler) {
//   router.post(path, requireRoles(...roles), objectBody, sendResult(handler));
// }

// resource("/inventory/products", Product, {
//   searchFields: ["name", "sku", "barcode"],
//   populate: ["categoryId"],
//   list: erp.listProducts,
//   create: erp.createProduct,
//   update: erp.updateProduct,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Warehouse"],
// });
// resource("/inventory/categories", Category, {
//   searchFields: ["name", "code"],
//   list: erp.listCategories,
//   allowed: ["name", "code"],
//   roles: readRoles,
//   writeRoles: adminRoles,
// });
// resource("/inventory/warehouses", Warehouse, {
//   searchFields: ["name", "code", "city"],
//   list: erp.listWarehouses,
//   allowed: ["name", "code", "city", "manager", "capacity", "active"],
//   roles: readRoles,
//   writeRoles: adminRoles,
// });

// router.get("/inventory/stock/low", requireRoles(...readRoles), sendResult(async (req) => {
//   const products = await erp.listProducts(req.user, { ...req.query, pageSize: 100 });
//   const items = products.items.filter((product) => product.stock <= product.minimum);
//   return { items, pagination: { ...products.pagination, total: items.length, pages: Math.ceil(items.length / products.pagination.pageSize) } };
// }));
// router.get("/inventory/stock/valuation", requireRoles(...readRoles), sendResult((req) => erp.inventoryReport(req.user, req.query)));
// router.get("/inventory/stock", requireRoles(...readRoles), sendResult((req) => erp.listStock(req.user, req.query)));
// router.get("/inventory/stock/:productId", requireRoles(...readRoles), sendResult(async (req) => {
//   const product = await erp.findTenantRecord(Product, req.params.productId, req.user.companyId);
//   const result = await erp.listRecords(Stock, req.user, req.query, {
//     populate: ["productId", "warehouseId"], extra: { productId: product._id }, warehouseScoped: true,
//   });
//   return result;
// }));
// router.get("/inventory/movements", requireRoles(...readRoles), sendResult((req) => erp.listMovements(req.user, req.query)));
// router.get("/inventory/movements/:id", requireRoles(...readRoles), sendResult(async (req) => ({
//   item: await erp.findTenantRecord(StockMovement, req.params.id, req.user.companyId),
// })));
// router.post("/inventory/adjustments", requireRoles("Admin", "Manager", "Warehouse"), objectBody, sendResult((req) => erp.adjustStock(req.user, req.body), 201));

// resource("/inventory/transfers", StockTransfer, {
//   searchFields: ["reference", "status"],
//   populate: ["sourceWarehouseId", "destinationWarehouseId"],
//   create: erp.createTransfer,
//   update: erp.updateTransfer,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Warehouse"],
//   warehouseScoped: true,
//   warehouseFields: ["sourceWarehouseId", "destinationWarehouseId"],
// });
// action("/inventory/transfers/:id/complete", ["Admin", "Manager", "Warehouse"], (req) => erp.completeTransfer(req.user, req.params.id));
// resource("/inventory/counts", InventoryCount, {
//   searchFields: ["reference", "status"],
//   populate: ["warehouseId"],
//   create: erp.createInventoryCount,
//   update: erp.updateInventoryCount,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Warehouse"],
//   warehouseScoped: true,
// });
// action("/inventory/counts/:id/reconcile", ["Admin", "Manager", "Warehouse"], (req) => erp.reconcileCount(req.user, req.params.id, req.body));

// resource("/purchasing/suppliers", Supplier, {
//   searchFields: ["name", "contact", "city", "email"],
//   list: erp.listSuppliers,
//   create: erp.createSupplier,
//   allowed: ["name", "contact", "city", "email", "phone", "active"],
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Accountant"],
//   detail: async (user, id) => {
//     const supplier = await erp.findTenantRecord(Supplier, id, user.companyId);
//     const [orders, payments] = await Promise.all([
//       PurchaseOrder.find({ companyId: user.companyId, supplierId: supplier._id }).sort({ createdAt: -1 }).limit(5),
//       Payment.find({ companyId: user.companyId, supplierId: supplier._id, direction: "payable" }).sort({ paidAt: -1 }).limit(5),
//     ]);
//     return {
//       item: erp.publicItem(supplier),
//       recentOrders: orders.map(erp.publicItem),
//       recentPayments: payments.map(erp.publicItem),
//       orderCount: await PurchaseOrder.countDocuments({ companyId: user.companyId, supplierId: supplier._id }),
//       payableBalance: fromMillis(supplier.payableBalanceMillis),
//     };
//   },
// });
// resource("/purchasing/orders", PurchaseOrder, {
//   searchFields: ["reference", "status"],
//   populate: ["supplierId", "warehouseId", "lines.productId"],
//   create: erp.createPurchaseOrder,
//   update: erp.updatePurchaseOrder,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Accountant"],
//   warehouseScoped: true,
// });
// action("/purchasing/orders/:id/submit", ["Admin", "Manager", "Accountant"], (req) => erp.transitionPurchaseOrder(req.user, req.params.id, "submit"));
// action("/purchasing/orders/:id/approve", ["Admin", "Manager"], (req) => erp.transitionPurchaseOrder(req.user, req.params.id, "approve"));
// action("/purchasing/orders/:id/reject", ["Admin", "Manager"], (req) => erp.transitionPurchaseOrder(req.user, req.params.id, "reject", req.body.reason || ""));
// action("/purchasing/orders/:id/cancel", ["Admin", "Manager", "Accountant"], (req) => erp.transitionPurchaseOrder(req.user, req.params.id, "cancel"));
// resource("/purchasing/receipts", GoodsReceipt, {
//   searchFields: ["reference", "status"],
//   populate: ["purchaseOrderId", "supplierId", "warehouseId", "lines.productId"],
//   create: erp.createGoodsReceipt,
//   update: erp.updateGoodsReceipt,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Warehouse"],
//   warehouseScoped: true,
// });
// action("/purchasing/receipts/:id/validate", ["Admin", "Manager", "Warehouse"], (req) => erp.validateGoodsReceipt(req.user, req.params.id, req.body));

// resource("/sales/customers", Customer, {
//   searchFields: ["name", "contact", "city", "email"],
//   list: erp.listCustomers,
//   create: erp.createCustomer,
//   allowed: ["name", "contact", "city", "email", "phone", "active"],
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Sales"],
//   detail: async (user, id) => {
//     const customer = await erp.findTenantRecord(Customer, id, user.companyId);
//     const [orders, payments] = await Promise.all([
//       CustomerOrder.find({ companyId: user.companyId, customerId: customer._id }).sort({ createdAt: -1 }).limit(5),
//       Payment.find({ companyId: user.companyId, customerId: customer._id, direction: "receivable" }).sort({ paidAt: -1 }).limit(5),
//     ]);
//     const invoices = await Invoice.find({ companyId: user.companyId, customerId: customer._id, status: { $in: ["validated", "partial", "overdue", "paid"] } });
//     return {
//       item: erp.publicItem(customer),
//       recentOrders: orders.map(erp.publicItem),
//       recentPayments: payments.map(erp.publicItem),
//       orderCount: await CustomerOrder.countDocuments({ companyId: user.companyId, customerId: customer._id }),
//       sales: fromMillis(invoices.reduce((sum, invoice) => sum + invoice.totalMillis, 0)),
//       receivables: fromMillis(invoices.reduce((sum, invoice) => sum + invoice.balanceMillis, 0)),
//     };
//   },
// });
// resource("/sales/quotations", Quotation, {
//   searchFields: ["reference", "status"],
//   populate: ["customerId", "lines.productId"],
//   create: erp.createQuotation,
//   update: erp.updateQuotation,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Sales"],
// });
// action("/sales/quotations/:id/send", ["Admin", "Manager", "Sales"], (req) => erp.quotationAction(req.user, req.params.id, "send"));
// action("/sales/quotations/:id/accept", ["Admin", "Manager", "Sales"], (req) => erp.quotationAction(req.user, req.params.id, "accept"));
// action("/sales/quotations/:id/reject", ["Admin", "Manager", "Sales"], (req) => erp.quotationAction(req.user, req.params.id, "reject"));
// action("/sales/quotations/:id/convert", ["Admin", "Manager", "Sales"], (req) => erp.quotationAction(req.user, req.params.id, "convert"));
// resource("/sales/orders", CustomerOrder, {
//   searchFields: ["reference", "status"],
//   populate: ["customerId", "warehouseId", "lines.productId"],
//   create: erp.createCustomerOrder,
//   update: erp.updateCustomerOrder,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Sales"],
//   warehouseScoped: true,
// });
// action("/sales/orders/:id/confirm", ["Admin", "Manager", "Sales"], (req) => erp.confirmOrder(req.user, req.params.id));
// action("/sales/orders/:id/cancel", ["Admin", "Manager", "Sales"], (req) => erp.cancelOrder(req.user, req.params.id));
// resource("/sales/deliveries", Delivery, {
//   searchFields: ["reference", "status", "responsible"],
//   populate: ["orderId", "customerId", "warehouseId", "lines.productId"],
//   create: erp.createDelivery,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Warehouse"],
//   warehouseScoped: true,
// });
// action("/sales/deliveries/:id/validate", ["Admin", "Manager", "Warehouse"], (req) => erp.validateDelivery(req.user, req.params.id));

// resource("/finance/invoices", Invoice, {
//   searchFields: ["reference", "status"],
//   populate: ["customerId", "orderId", "lines.productId"],
//   list: erp.listInvoices,
//   create: erp.createInvoice,
//   update: erp.updateInvoice,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Accountant"],
// });
// action("/finance/invoices/:id/validate", ["Admin", "Manager", "Accountant"], (req) => erp.validateInvoice(req.user, req.params.id));
// action("/finance/invoices/:id/cancel", ["Admin", "Manager", "Accountant"], (req) => erp.cancelInvoice(req.user, req.params.id, req.body));
// resource("/finance/customer-payments", Payment, {
//   searchFields: ["reference", "status"],
//   populate: ["customerId", "invoiceId"],
//   list: (user, query) => erp.listPayments(user, query, "receivable"),
//   detail: async (user, id) => {
//     const item = await erp.findTenantRecord(Payment, id, user.companyId);
//     assert(item.direction === "receivable", 404, "PAYMENT_NOT_FOUND", "Payment not found.");
//     return { item: erp.publicItem(item) };
//   },
//   create: erp.recordCustomerPayment,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Accountant"],
//   allowDelete: false,
// });
// resource("/finance/supplier-payments", Payment, {
//   searchFields: ["reference", "status"],
//   populate: ["supplierId"],
//   list: (user, query) => erp.listPayments(user, query, "payable"),
//   detail: async (user, id) => {
//     const item = await erp.findTenantRecord(Payment, id, user.companyId);
//     assert(item.direction === "payable", 404, "PAYMENT_NOT_FOUND", "Payment not found.");
//     return { item: erp.publicItem(item) };
//   },
//   create: erp.recordSupplierPayment,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Accountant"],
//   allowDelete: false,
// });
// resource("/purchasing/payments", Payment, {
//   searchFields: ["reference", "status"],
//   populate: ["supplierId"],
//   list: (user, query) => erp.listPayments(user, query, "payable"),
//   detail: async (user, id) => {
//     const item = await erp.findTenantRecord(Payment, id, user.companyId);
//     assert(item.direction === "payable", 404, "PAYMENT_NOT_FOUND", "Payment not found.");
//     return { item: erp.publicItem(item) };
//   },
//   create: erp.recordSupplierPayment,
//   roles: readRoles,
//   writeRoles: ["Admin", "Manager", "Accountant"],
//   allowDelete: false,
// });
// action("/finance/customer-payments/:id/void", ["Admin", "Manager", "Accountant"], (req) => erp.voidPayment(req.user, req.params.id, req.body));
// action("/finance/supplier-payments/:id/void", ["Admin", "Manager", "Accountant"], (req) => erp.voidPayment(req.user, req.params.id, req.body));
// action("/purchasing/payments/:id/void", ["Admin", "Manager", "Accountant"], (req) => erp.voidPayment(req.user, req.params.id, req.body));
// router.get("/finance/overview", requireRoles(...readRoles), sendResult((req) => erp.financialOverview(req.user, req.query)));

// router.get("/dashboard", requireRoles(...readRoles), sendResult((req) => erp.dashboard(req.user, req.query)));
// router.get("/dashboard/sales", requireRoles(...readRoles), sendResult(async (req) => ({ items: (await erp.financialOverview(req.user, req.query)).monthly })));
// router.get("/reports", requireRoles(...readRoles), sendResult(async () => ({
//   items: [
//     { name: "Sales performance", module: "sales", path: "/reports/sales" },
//     { name: "Purchases and suppliers", module: "purchasing", path: "/reports/purchases" },
//     { name: "Inventory valuation", module: "inventory", path: "/reports/inventory" },
//     { name: "Accounts receivable aging", module: "finance", path: "/reports/aging" },
//   ],
// })));
// router.get("/reports/sales", requireRoles(...readRoles), sendResult((req) => erp.salesReport(req.user, req.query)));
// router.get("/reports/purchases", requireRoles(...readRoles), sendResult((req) => erp.purchasesReport(req.user, req.query)));
// router.get("/reports/inventory", requireRoles(...readRoles), sendResult((req) => erp.inventoryReport(req.user, req.query)));
// router.get("/reports/aging", requireRoles(...readRoles), sendResult((req) => erp.agingReport(req.user, req.query)));
// router.get("/reports/movements", requireRoles(...readRoles), sendResult((req) => erp.listMovements(req.user, req.query)));
// router.get("/reports/financial", requireRoles(...readRoles), sendResult((req) => erp.financialOverview(req.user, req.query)));
// router.get("/reports/payments", requireRoles(...readRoles), sendResult((req) => erp.paymentsReport(req.user, req.query)));

// router.get("/administration/company", requireRoles(...readRoles), sendResult(async (req) => ({ item: await erp.getCompanySettings(req.user) })));
// router.patch("/administration/company", requireRoles(...adminRoles), objectBody, sendResult((req) => erp.updateCompanySettings(req.user, req.body)));
// resource("/administration/users", User, {
//   searchFields: ["name", "email"],
//   list: erp.listUsers,
//   create: erp.createUser,
//   update: erp.updateUser,
//   roles: adminRoles,
//   writeRoles: ["Admin"],
//   allowDelete: true,
// });
// router.get("/administration/roles", requireRoles(...adminRoles), sendResult((req) => erp.listRoles(req.user)));
// router.patch("/administration/roles/:id", requireRoles("Admin"), objectBody, sendResult((req) => erp.updateRole(req.user, req.params.id, req.body)));
// router.get("/administration/notifications", requireRoles(...readRoles), sendResult(async (req) => ({
//   ...(await erp.listNotifications(req.user, req.query)),
//   preferences: await erp.notificationPreferences(req.user),
// })));
// router.patch("/administration/notifications", requireRoles(...adminRoles), objectBody, sendResult((req) => erp.updateNotificationPreferences(req.user, req.body.preferences || req.body)));
// router.post("/administration/notifications/read-all", requireRoles(...readRoles), sendResult((req) => erp.markAllNotificationsRead(req.user)));
// router.post("/administration/notifications/:id/read", requireRoles(...readRoles), sendResult((req) => erp.markNotificationRead(req.user, req.params.id, true)));
// router.patch("/administration/notifications/:id", requireRoles(...readRoles), objectBody, sendResult((req) => {
//   const read = req.body.read ?? req.body.status === "Read";
//   return erp.markNotificationRead(req.user, req.params.id, Boolean(read));
// }));

// router.use((req, res, next) => next(new ApiError(404, "NOT_FOUND", `No API route matches ${req.method} ${req.path}.`)));

// export default router;
