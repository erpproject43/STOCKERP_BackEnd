import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import request from "supertest";
import { MongoMemoryReplSet } from "mongodb-memory-server";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-secret-that-is-long-enough-for-jwt-signing";

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
process.env.MONGODB_URI = replSet.getUri("stockerp-warehouse-test");
const { default: app } = await import("../src/app.js");
const database = await import("../src/config/database.js");
const { models } = await import("../src/models/index.js");

let company;
let otherCompany;
let warehouses;
let product;
let manager;
let staff;
let token;

const makeToken = (user) => jwt.sign(
  { v: user.tokenVersion },
  process.env.JWT_SECRET,
  { subject: String(user._id), expiresIn: "10m" },
);

async function makeUser(role, email, assigned = []) {
  return models.User.create({
    companyId: company._id,
    name: role,
    email,
    passwordHash: await bcrypt.hash("Password!12345", 4),
    role,
    warehouseIds: assigned,
  });
}

beforeAll(async () => {
  await database.connectDatabase(process.env.MONGODB_URI);
});

beforeEach(async () => {
  await Promise.all(Object.values(models).map((Model) => Model.deleteMany({})));
  company = await models.Company.create({ name: "Tenant One" });
  otherCompany = await models.Company.create({ name: "Tenant Two" });
  warehouses = await models.Warehouse.create([
    { companyId: company._id, name: "Tunis", code: "TUN" },
    { companyId: company._id, name: "Sousse", code: "SOU" },
    { companyId: otherCompany._id, name: "Other", code: "OTH" },
  ]);
  const category = await models.Category.create({ companyId: company._id, name: "Devices", code: "DEV" });
  product = await models.Product.create({
    companyId: company._id,
    name: "Laptop",
    sku: "LAP-1",
    categoryId: category._id,
    sellingPriceMillis: 1000,
  });
  manager = await makeUser("Manager", "manager@example.test");
  staff = await makeUser("Warehouse", "staff@example.test", [warehouses[0]._id]);
  token = makeToken(staff);
});

afterAll(async () => {
  await database.disconnectDatabase();
  await replSet.stop();
});

describe("warehouse access and assignments", () => {
  it("limits warehouse catalog, stock, locations, and count operations to active assignments", async () => {
    await models.Stock.create([
      { companyId: company._id, productId: product._id, warehouseId: warehouses[0]._id, onHand: 5 },
      { companyId: company._id, productId: product._id, warehouseId: warehouses[1]._id, onHand: 8 },
    ]);

    await request(app)
      .get("/api/v1/warehouse/warehouses")
      .set("Authorization", `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) => expect(body.items.map((row) => row.name)).toEqual(["Tunis"]));

    await request(app)
      .get("/api/v1/warehouse/stock")
      .set("Authorization", `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) => expect(body.items.map((row) => row.onHand)).toEqual([5]));

    await request(app)
      .get(`/api/v1/warehouse/products/${product._id}/locations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) => expect(body).toHaveLength(1));

    await request(app)
      .post("/api/v1/warehouse/counts")
      .set("Authorization", `Bearer ${token}`)
      .send({ warehouseId: String(warehouses[1]._id) })
      .expect(403);

    await request(app)
      .get("/api/v1/warehouse/transfers")
      .set("Authorization", `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) => expect(body.items).toHaveLength(0));

    await request(app)
      .post("/api/v1/warehouse/transfers")
      .set("Authorization", `Bearer ${token}`)
      .send({
        sourceWarehouseId: String(warehouses[0]._id),
        destinationWarehouseId: String(warehouses[1]._id),
        lines: [{ productId: String(product._id), quantity: 1 }],
      })
      .expect(403);
  });

  it("lets a Manager assign only active same-company warehouses and clears assignments on deactivation", async () => {
    const managerToken = makeToken(manager);
    const userPath = `/api/v1/manager/users/${staff._id}`;

    await request(app)
      .patch(userPath)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ warehouseIds: [String(warehouses[0]._id), String(warehouses[0]._id)] })
      .expect(400);

    await request(app)
      .patch(userPath)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ warehouseIds: [String(warehouses[0]._id), String(warehouses[1]._id)] })
      .expect(200)
      .expect(({ body }) => expect(body.warehouseIds).toHaveLength(2));

    await request(app)
      .get("/api/v1/manager/users")
      .set("Authorization", `Bearer ${managerToken}`)
      .expect(200)
      .expect(({ body }) => {
        const assignedUser = body.items.find((row) => String(row._id) === String(staff._id));
        expect(assignedUser.warehouseIds.map((row) => row.name).sort()).toEqual(["Sousse", "Tunis"]);
      });

    const additionalStaff = await makeUser("Warehouse", "staff-two@example.test");
    const assignmentPath = `/api/v1/manager/users/warehouses/${warehouses[0]._id}/employees`;
    await request(app)
      .patch(assignmentPath)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ employeeIds: [String(additionalStaff._id)], assigned: true })
      .expect(200)
      .expect(({ body }) => expect(body.updatedCount).toBe(1));
    await request(app)
      .get(`/api/v1/manager/users?warehouseId=${warehouses[0]._id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .expect(200)
      .expect(({ body }) => expect(body.items.map((row) => row.email).sort()).toEqual(["staff-two@example.test", "staff@example.test"]));
    await request(app)
      .patch(assignmentPath)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ employeeIds: [String(additionalStaff._id), String(additionalStaff._id)], assigned: true })
      .expect(400);
    await request(app)
      .patch(assignmentPath)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ employeeIds: [String(additionalStaff._id)], assigned: false })
      .expect(200)
      .expect(({ body }) => expect(body.updatedCount).toBe(1));

    await request(app)
      .patch(userPath)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ warehouseIds: [String(warehouses[2]._id)] })
      .expect(400);

    await request(app)
      .patch(`/api/v1/manager/users/${staff._id}/status`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ active: false })
      .expect(200)
      .expect(({ body }) => expect(body.warehouseIds).toEqual([]));

    await request(app)
      .patch(userPath)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ warehouseIds: [String(warehouses[0]._id)] })
      .expect(409);
  });

  it("registers opening stock once, atomically with its movement, only for an assigned warehouse", async () => {
    const opening = {
      productId: String(product._id),
      warehouseId: String(warehouses[0]._id),
      quantity: 20,
      reason: "Physical opening count",
    };

    await request(app)
      .get(`/api/v1/manager/users?warehouseId=${warehouses[0]._id}`)
      .set("Authorization", `Bearer ${makeToken(manager)}`)
      .expect(200)
      .expect(({ body }) => expect(body.items.map((row) => row.email)).toEqual(["staff@example.test"]));

    await request(app)
      .post("/api/v1/warehouse/stock/opening")
      .set("Authorization", `Bearer ${token}`)
      .send({ ...opening, warehouseId: String(warehouses[1]._id) })
      .expect(403);

    await request(app)
      .post("/api/v1/warehouse/stock/opening")
      .set("Authorization", `Bearer ${token}`)
      .send({ ...opening, quantity: 0 })
      .expect(400);

    const response = await request(app)
      .post("/api/v1/warehouse/stock/opening")
      .set("Authorization", `Bearer ${token}`)
      .send(opening)
      .expect(201);
    expect(response.body.stock.available).toBe(20);
    expect(response.body.movement.type).toBe("opening");
    expect(response.body.movement.note).toBe("Physical opening count");
    expect(await models.Stock.countDocuments({ companyId: company._id, productId: product._id })).toBe(1);
    expect(await models.StockMovement.countDocuments({ companyId: company._id, productId: product._id })).toBe(1);
    expect(await models.Product.countDocuments({ companyId: company._id })).toBe(1);

    await request(app)
      .post("/api/v1/warehouse/stock/opening")
      .set("Authorization", `Bearer ${token}`)
      .send(opening)
      .expect(409);
    expect(await models.StockMovement.countDocuments({ companyId: company._id, productId: product._id })).toBe(1);

    const managerToken = makeToken(manager);
    await request(app)
      .patch(`/api/v1/manager/users/warehouses/${warehouses[1]._id}/employees`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ employeeIds: [String(staff._id)], assigned: true })
      .expect(200);
    await request(app)
      .post("/api/v1/warehouse/stock/opening")
      .set("Authorization", `Bearer ${token}`)
      .send({ ...opening, warehouseId: String(warehouses[1]._id), quantity: 10 })
      .expect(201);
    expect(await models.Product.countDocuments({ companyId: company._id })).toBe(1);
    expect(await models.Stock.countDocuments({ companyId: company._id, productId: product._id })).toBe(2);
    await request(app)
      .get(`/api/v1/manager/stock?productId=${product._id}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .expect(200)
      .expect(({ body }) => expect(body.items.map((row) => row.onHand).sort()).toEqual([10, 20]));
  });

  it("returns enriched stock levels with tenant, warehouse, category, and status filters", async () => {
    const category = await models.Category.findOne({ companyId: company._id });
    const lowProduct = await models.Product.create({
      companyId: company._id,
      name: "Keyboard",
      sku: "KEY-1",
      categoryId: category._id,
      sellingPriceMillis: 1000,
      minimum: 5,
    });
    await models.Stock.create([
      { companyId: company._id, productId: product._id, warehouseId: warehouses[0]._id, onHand: 5 },
      { companyId: company._id, productId: lowProduct._id, warehouseId: warehouses[0]._id, onHand: 3 },
      { companyId: company._id, productId: lowProduct._id, warehouseId: warehouses[1]._id, onHand: 0 },
      { companyId: otherCompany._id, productId: lowProduct._id, warehouseId: warehouses[2]._id, onHand: 50 },
    ]);

    await request(app)
      .get(`/api/v1/manager/stock?categoryId=${category._id}&status=LOW_STOCK`)
      .set("Authorization", `Bearer ${makeToken(manager)}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body.total).toBe(1);
        expect(body.items[0]).toMatchObject({
          onHand: 3,
          physicalQuantity: 3,
          reservedQuantity: 0,
          available: 3,
          availableQuantity: 3,
          minimum: 5,
          category: "Devices",
          status: "LOW_STOCK",
        });
      });

    await request(app)
      .get("/api/v1/warehouse/stock?status=OUT_OF_STOCK")
      .set("Authorization", `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) => expect(body.items).toHaveLength(0));
  });

  it("does not deliver more than the reserved quantity", async () => {
    const customer = await models.Customer.create({ companyId: company._id, name: "Customer One" });
    const order = await models.CustomerOrder.create({
      companyId: company._id,
      reference: "ORD-1",
      customerId: customer._id,
      warehouseId: warehouses[0]._id,
      status: "confirmed",
      lines: [{ productId: product._id, quantity: 5, unitPriceMillis: 1000 }],
    });
    await models.Stock.create({
      companyId: company._id,
      productId: product._id,
      warehouseId: warehouses[0]._id,
      onHand: 5,
      reserved: 2,
    });

    const delivery = await request(app)
      .post("/api/v1/warehouse/deliveries")
      .set("Authorization", `Bearer ${token}`)
      .send({ orderId: String(order._id), lines: [{ lineId: String(order.lines[0]._id), quantity: 3 }] })
      .expect(201);
    await request(app)
      .post(`/api/v1/warehouse/deliveries/${delivery.body._id}/validate`)
      .set("Authorization", `Bearer ${token}`)
      .expect(409);

    const unchanged = await models.Stock.findOne({ companyId: company._id, productId: product._id });
    expect(unchanged.onHand).toBe(5);
    expect(unchanged.reserved).toBe(2);
    expect((await models.CustomerOrder.findById(order._id)).lines[0].quantityDelivered).toBe(0);

    const validDelivery = await request(app)
      .post("/api/v1/warehouse/deliveries")
      .set("Authorization", `Bearer ${token}`)
      .send({ orderId: String(order._id), lines: [{ lineId: String(order.lines[0]._id), quantity: 2 }] })
      .expect(201);
    await request(app)
      .post(`/api/v1/warehouse/deliveries/${validDelivery.body._id}/validate`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const updated = await models.Stock.findOne({ companyId: company._id, productId: product._id });
    expect(updated.onHand).toBe(3);
    expect(updated.reserved).toBe(0);
  });
});
