import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import request from "supertest";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { MongoMemoryReplSet } from "mongodb-memory-server";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-secret-that-is-long-enough-for-jwt-signing";
jest.setTimeout(60000);

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
process.env.MONGODB_URI = replSet.getUri("stockerp-test");
const { default: app } = await import("../src/app.js");
const database = await import("../src/config/database.js");
const models = await import("../src/models/index.js");

let companyA;
let companyB;
let adminA;
let tokenA;
let warehouseA;
let categoryA;
let productA;

async function seedCompany(name, email) {
  const company = await models.Company.create({ name });
  const warehouse = await models.Warehouse.create({ companyId: company._id, name: "Main" });
  const category = await models.Category.create({ companyId: company._id, name: "General", code: "GEN" });
  const product = await models.Product.create({
    companyId: company._id,
    name: `${name} item`,
    sku: `${name.slice(0, 3).toUpperCase()}-001`,
    categoryId: category._id,
    purchaseCostMillis: 1200,
    sellingPriceMillis: 2500,
    minimum: 1,
  });
  const user = await models.User.create({
    companyId: company._id,
    name: "Test Admin",
    email,
    passwordHash: await bcrypt.hash("Password!12345", 4),
    role: "Admin",
    emailVerifiedAt: new Date(),
    warehouseIds: [warehouse._id],
  });
  return { company, warehouse, category, product, user };
}

function bearer(user) {
  return jwt.sign(
    { companyId: String(user.companyId), role: user.role, tokenVersion: user.tokenVersion || 0 },
    process.env.JWT_SECRET,
    { subject: String(user._id), expiresIn: "10m", issuer: "stockerp-api", audience: "stockerp-client" },
  );
}

beforeAll(async () => {
  await database.connectDatabase(process.env.MONGODB_URI);
});

beforeEach(async () => {
  await Promise.all(Object.values(models.models).map((Model) => Model.deleteMany({})));
  const first = await seedCompany("Tenant Alpha", "alpha@example.test");
  const second = await seedCompany("Tenant Beta", "beta@example.test");
  companyA = first.company;
  companyB = second.company;
  adminA = first.user;
  warehouseA = first.warehouse;
  categoryA = first.category;
  productA = first.product;
  tokenA = bearer(adminA);
});

afterAll(async () => {
  await database.disconnectDatabase();
  await replSet.stop();
});

describe("HTTP API", () => {
  it("serves health and OpenAPI without a database-backed login", async () => {
    await request(app).get("/health").expect(200).expect(({ body }) => expect(body.status).toBe("ok"));
    await request(app).get("/openapi.json").expect(200).expect(({ body }) => {
      expect(body.paths["/inventory/products"]).toBeDefined();
      expect(body.paths["/sales/orders/{id}/confirm"]).toBeDefined();
    });
  });

  it("requires authentication and scopes resources to the caller's company", async () => {
    await request(app).get("/api/v1/inventory/products").expect(401).expect(({ body }) => {
      expect(body.error.code).toBe("UNAUTHENTICATED");
    });
    const response = await request(app)
      .get("/api/v1/inventory/products")
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0].name).toBe("Tenant Alpha item");
    expect(response.body.items[0].companyId).toBe(String(companyA._id));
    expect(response.body.items[0].companyId).not.toBe(String(companyB._id));
  });

  it("uses verified passwords and rotates a secure refresh cookie on login", async () => {
    const response = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "alpha@example.test", password: "Password!12345" })
      .expect(200);
    expect(response.body.accessToken).toBeTruthy();
    expect(response.headers["set-cookie"][0]).toContain("HttpOnly");
    await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "alpha@example.test", password: "incorrect-password" })
      .expect(401);
    const originalCookie = response.headers["set-cookie"][0].split(";")[0];
    const refreshed = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", originalCookie)
      .expect(200);
    const rotatedCookie = refreshed.headers["set-cookie"][0].split(";")[0];
    expect(rotatedCookie).not.toBe(originalCookie);
    await request(app).post("/api/v1/auth/refresh").set("Cookie", originalCookie).expect(401);
    await request(app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${refreshed.body.accessToken}`)
      .set("Cookie", rotatedCookie)
      .expect(200);
    await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${refreshed.body.accessToken}`)
      .expect(401)
      .expect(({ body }) => expect(body.error.code).toBe("REVOKED_TOKEN"));
  });

  it("rejects client tenant fields and records product opening stock as a movement", async () => {
    await request(app)
      .post("/api/v1/inventory/products")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ name: "Injected", sku: "INJ-1", categoryId: String(categoryA._id), selling: 2, companyId: String(companyB._id) })
      .expect(400)
      .expect(({ body }) => expect(body.error.code).toBe("FORBIDDEN_FIELD"));

    const response = await request(app)
      .post("/api/v1/inventory/products")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        name: "Opening stock item",
        sku: "OPEN-1",
        categoryId: String(categoryA._id),
        purchase: 1.25,
        selling: 2,
        stock: 7,
        minimum: 2,
        warehouseId: String(warehouseA._id),
      })
      .expect(201);
    expect(response.body.item.purchase).toBe(1.25);
    const stock = await models.Stock.findOne({ companyId: companyA._id, productId: response.body.item._id });
    expect(stock.onHand).toBe(7);
    expect(await models.StockMovement.countDocuments({ companyId: companyA._id, type: "opening" })).toBe(1);
  });

  it("applies company-configured role permissions to protected routes", async () => {
    await models.Role.create({ companyId: companyA._id, name: "Admin", permissions: [] });
    await request(app)
      .get("/api/v1/inventory/products")
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(403)
      .expect(({ body }) => expect(body.error.code).toBe("FORBIDDEN"));
  });

  it("does not treat an unassigned warehouse user's empty scope as company-wide access", async () => {
    await models.Stock.create({
      companyId: companyA._id,
      productId: productA._id,
      warehouseId: warehouseA._id,
      onHand: 5,
      reserved: 0,
      averageCostMillis: 1200,
    });
    const warehouseUser = await models.User.create({
      companyId: companyA._id,
      name: "Unassigned Warehouse User",
      email: "warehouse@example.test",
      passwordHash: await bcrypt.hash("Password!12345", 4),
      role: "Warehouse",
      emailVerifiedAt: new Date(),
      warehouseIds: [],
    });
    const warehouseToken = bearer(warehouseUser);
    await request(app)
      .get("/api/v1/inventory/stock")
      .set("Authorization", `Bearer ${warehouseToken}`)
      .expect(200)
      .expect(({ body }) => expect(body.items).toHaveLength(0));
    await request(app)
      .get("/api/v1/inventory/warehouses")
      .set("Authorization", `Bearer ${warehouseToken}`)
      .expect(200)
      .expect(({ body }) => expect(body.items).toHaveLength(0));
    await request(app)
      .post("/api/v1/inventory/products")
      .set("Authorization", `Bearer ${warehouseToken}`)
      .send({
        name: "Unassigned stock item",
        sku: "NO-WH-1",
        categoryId: String(categoryA._id),
        selling: 2,
        stock: 3,
        warehouseId: String(warehouseA._id),
      })
      .expect(403)
      .expect(({ body }) => expect(body.error.code).toBe("WAREHOUSE_FORBIDDEN"));
  });

  it("validates purchase receipt, order reservation, delivery, invoice and partial payment atomically", async () => {
    const supplier = await models.Supplier.create({
      companyId: companyA._id, name: "Supplier A", payableBalanceMillis: 0,
    });
    const customer = await models.Customer.create({ companyId: companyA._id, name: "Customer A" });
    await models.Stock.create({
      companyId: companyA._id, productId: productA._id, warehouseId: warehouseA._id,
      onHand: 10, reserved: 0, averageCostMillis: 1000,
    });

    const purchase = await request(app)
      .post("/api/v1/purchasing/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        supplierId: String(supplier._id),
        warehouseId: String(warehouseA._id),
        lines: [{ productId: String(productA._id), quantity: 5, unitPrice: 2 }],
      })
      .expect(201);
    const purchaseId = purchase.body.item.id;
    await request(app).post(`/api/v1/purchasing/orders/${purchaseId}/submit`).set("Authorization", `Bearer ${tokenA}`).expect(200);
    await request(app).post(`/api/v1/purchasing/orders/${purchaseId}/approve`).set("Authorization", `Bearer ${tokenA}`).expect(200);
    const receipt = await request(app)
      .post("/api/v1/purchasing/receipts")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        purchaseOrderId: purchaseId,
        lines: [{ productId: String(productA._id), quantity: 4 }],
      })
      .expect(201);
    await request(app)
      .post(`/api/v1/purchasing/receipts/${receipt.body.item.id}/validate`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);

    let stock = await models.Stock.findOne({ companyId: companyA._id, productId: productA._id, warehouseId: warehouseA._id });
    expect(stock.onHand).toBe(14);
    expect(stock.averageCostMillis).toBe(1286);
    expect(await models.StockMovement.countDocuments({ companyId: companyA._id, sourceType: "goods-receipt" })).toBe(1);

    const order = await request(app)
      .post("/api/v1/sales/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        customerId: String(customer._id),
        warehouseId: String(warehouseA._id),
        lines: [{ productId: String(productA._id), quantity: 3, unitPrice: 5 }],
      })
      .expect(201);
    await request(app)
      .post(`/api/v1/sales/orders/${order.body.item.id}/confirm`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
    stock = await models.Stock.findById(stock._id);
    expect(stock.reserved).toBe(3);

    const delivery = await request(app)
      .post("/api/v1/sales/deliveries")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        orderId: order.body.item.id,
        lines: [{ productId: String(productA._id), quantity: 2 }],
      })
      .expect(201);
    await request(app)
      .post(`/api/v1/sales/deliveries/${delivery.body.item.id}/validate`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
    stock = await models.Stock.findById(stock._id);
    expect(stock.onHand).toBe(12);
    expect(stock.reserved).toBe(1);

    const invoice = await request(app)
      .post("/api/v1/finance/invoices")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ orderId: order.body.item.id, dueDate: "2027-01-30" })
      .expect(201);
    await request(app)
      .post(`/api/v1/finance/invoices/${invoice.body.item.id}/validate`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
    await request(app)
      .post("/api/v1/finance/customer-payments")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ invoiceId: invoice.body.item.id, amount: 5, method: "cash" })
      .expect(201);
    await request(app)
      .get("/api/v1/reports/payments?direction=receivable")
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body.items).toHaveLength(1);
        expect(body.items[0].amount).toBe(5);
        expect(body.pagination.total).toBe(1);
      });
    await request(app)
      .post("/api/v1/finance/customer-payments")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ invoiceId: invoice.body.item.id, amount: 7, method: "cash" })
      .expect(422);
    const savedInvoice = await models.Invoice.findOne({ reference: invoice.body.item.id });
    expect(savedInvoice.paidMillis).toBe(5000);
    expect(savedInvoice.totalMillis).toBe(11900);
    expect(savedInvoice.balanceMillis).toBe(6900);
  });

  it("requires a manager's explicit approval for over-receipt and is idempotent", async () => {
    const supplier = await models.Supplier.create({ companyId: companyA._id, name: "Supplier A" });
    const po = await models.PurchaseOrder.create({
      companyId: companyA._id,
      reference: "PO-TEST-1",
      supplierId: supplier._id,
      warehouseId: warehouseA._id,
      lines: [{ productId: productA._id, quantity: 2, unitPriceMillis: 1000, totalMillis: 2000, subtotalMillis: 2000 }],
      totalMillis: 2000,
      status: "approved",
    });
    const receipt = await request(app)
      .post("/api/v1/purchasing/receipts")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ purchaseOrderId: String(po._id), lines: [{ productId: String(productA._id), quantity: 3 }] })
      .expect(201);
    await request(app)
      .post(`/api/v1/purchasing/receipts/${receipt.body.item.id}/validate`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(422);
    expect(await models.Stock.countDocuments({ companyId: companyA._id })).toBe(0);

    await request(app)
      .post(`/api/v1/purchasing/receipts/${receipt.body.item.id}/validate`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ approveOverReceipt: true })
      .expect(200);
    await request(app)
      .post(`/api/v1/purchasing/receipts/${receipt.body.item.id}/validate`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ approveOverReceipt: true })
      .expect(409);
    const savedReceipt = await models.GoodsReceipt.findOne({ reference: receipt.body.item.id });
    expect(String(savedReceipt.overReceiptApprovedBy)).toBe(String(adminA._id));
    expect(await models.StockMovement.countDocuments({ companyId: companyA._id, sourceType: "goods-receipt" })).toBe(1);
  });

  it("reports purchase spend, lead time, and on-time delivery from validated receipts", async () => {
    const supplier = await models.Supplier.create({ companyId: companyA._id, name: "Metrics Supplier" });
    const expectedDeliveryDate = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const purchase = await request(app)
      .post("/api/v1/purchasing/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        supplierId: String(supplier._id),
        warehouseId: String(warehouseA._id),
        expectedDeliveryDate,
        lines: [{ productId: String(productA._id), quantity: 2, unitPrice: 2 }],
      })
      .expect(201);
    expect(new Date(purchase.body.item.expectedDeliveryDate).toISOString().slice(0, 10)).toBe(expectedDeliveryDate);
    await request(app)
      .post(`/api/v1/purchasing/orders/${purchase.body.item.id}/submit`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
    await request(app)
      .post(`/api/v1/purchasing/orders/${purchase.body.item.id}/approve`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
    const receipt = await request(app)
      .post("/api/v1/purchasing/receipts")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        purchaseOrderId: purchase.body.item.id,
        lines: [{ productId: String(productA._id), quantity: 2 }],
      })
      .expect(201);
    await request(app)
      .post(`/api/v1/purchasing/receipts/${receipt.body.item.id}/validate`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);

    await request(app)
      .get("/api/v1/reports/purchases")
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body.items).toHaveLength(1);
        expect(body.items[0].supplier).toBe("Metrics Supplier");
        expect(body.items[0].orders).toBe(1);
        expect(body.items[0].spend).toBe(4.76);
        expect(body.items[0].averageLeadTime).toBeGreaterThanOrEqual(0);
        expect(body.items[0].onTimeRate).toBe(100);
      });
  });
});
