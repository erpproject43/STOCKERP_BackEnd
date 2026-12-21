# STOCKERP backend discovery, design, and API contract

Status: architecture and workflow audit, 2026-12-14. Sections 1–5 preserve the
target API design; section 6 records the currently mounted implementation and
the remaining integration gaps.

## 1. Frontend findings

The React app is a Vite single-page application. Its API base URL is
`VITE_API_BASE_URL` (default `http://localhost:5000/api/v1`). The resource
service uses `GET`, `POST`, `PATCH`, and `DELETE`; its module services declare
the resource paths listed below.

The current UI does not yet call those services. Business data comes from
`seedData.js` and browser `localStorage` through `useMockResource`; sign-in is
also a local mock in `AuthContext`. `authService.js` and the module resource
services are present but unused. The dashboard, chart data, company settings,
notifications preferences, and subscription summary also contain local or
hard-coded demo data. Consequently:

- API paths below preserve the existing service paths under `/api/v1`.
- The existing UI request and response behavior is not yet a live API contract.
  An integration change will be needed after backend approval.
- UI identifiers such as `PO-2026-312` are display references, not MongoDB
  ObjectIds. Responses should expose both `id` (stable public reference) and
  `_id` (optional database identifier), and request lookup should accept the
  public reference used by the UI.
- Existing one-product forms are prototype shortcuts. Persist transaction line
  items as arrays and adapt the UI form to those arrays during integration.
- Company, customer, supplier, product, warehouse, and invoice references are
  currently submitted as display names. Resolve these to authorized database
  records server-side; do not treat them as trusted IDs or trust a submitted
  `companyId`.

## 2. Target page-to-API mapping

The routes in this section describe the intended contract. They are not all
mounted by the current Express application; see section 6 before relying on
them as live endpoints.

The standard resource contract for each CRUD resource is:

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/<resource>?page=1&pageSize=20&search=&status=&from=&to=` | Optional filters; validate sort fields | `{ items, pagination: { page, pageSize, total, pages } }` |
| GET | `/<resource>/:id` | Public reference or ObjectId | `{ item }` |
| POST | `/<resource>` | Validated create fields; server supplies company, actor, references, totals, and status | `{ item }` |
| PATCH | `/<resource>/:id` | Allowed mutable fields only; draft-only where applicable | `{ item }` |
| DELETE | `/<resource>/:id` | Only for safe, unreferenced records; otherwise archive/void workflow | `{ item }` |

Use a consistent error response, for example
`{ error: { code, message, details? } }`. Monetary response values are numeric
TND amounts to three decimal places. All resource lists and aggregates are
scoped to the authenticated company. Search, pagination, status and date filters
are server-side, even though the current mock UI filters locally.

| Frontend page(s) | Entity / model | API endpoints | UI request fields and response data | Operations and rules |
|---|---|---|---|---|
| Dashboard | Company-scoped aggregates over products, stock, orders, invoices, purchases, payments, movements | `GET /dashboard?period=month`; optional `GET /dashboard/sales?from=&to=` | UI needs sales, open orders, units on hand, receivables, low-stock products, recent orders/movements, monthly sales/purchases and category mix. Return computed `stats`, `recentOrders`, `lowStock`, `recentMovements`, and chart series. | Compute from persisted records, not seeded constants. Respect period and company scope. |
| Product catalog | `Product`, `Category`, `Stock` | `/inventory/products` CRUD (target) | Form: `name, sku, category, purchase, selling, minimum`; opening stock is recorded separately in Inventory. Table: name, sku/barcode, category, purchase/selling price, stock/minimum, status. | Unique SKU/barcode per company. Product creation must not change stock. Archive products referenced by activity. |
| Product categories | `Category` | `/inventory/categories` CRUD | Form: `name, code`. Table: name, code, product count, stock value, status. | Unique category code per company. Derive counts and valuation; reject deletion while products refer to it or archive instead. |
| Warehouses & depots | `Warehouse` | `/inventory/warehouses` CRUD | Form: `name, city, manager, capacity`. Table: name, city, manager, product count, capacity, status. | Company-unique code/name; preserve history and disallow deactivation if active stock/workflows require it. |
| Stock movement history | `StockMovement` | `GET /inventory/movements` | Search reference/product; table: reference, date, type, product, signed quantity, source/reference, warehouse. | Read-only append-only audit log; filter by product, warehouse, movement type and date. Writes happen only via validated stock workflows. |
| Inter-warehouse transfers | `StockTransfer`, `StockMovement`, `Stock` | `/inventory/transfers` CRUD; `POST /inventory/transfers/:id/complete` | Form: product, quantity, source and destination warehouse. Table: reference, product, units, source, destination, date, status. | Validate distinct authorized warehouses and available stock; completion atomically decrements source, increments destination, records movements, and is idempotent. |
| Physical inventory counts | `InventoryCount`, `StockMovement`, `Stock` | `/inventory/counts` CRUD; `POST /inventory/counts/:id/reconcile` | Form: warehouse, scheduled date, items to count. Table: reference, warehouse, scheduled date, item/count progress, status. Reconciliation body contains counted product/quantity lines. | Record expected and counted quantities, calculate variances, then reconcile using adjustment movements in a transaction. |
| Suppliers directory & details | `Supplier`, plus purchase and supplier-payment summaries | `/purchasing/suppliers` CRUD; `GET /purchasing/suppliers/:id` includes recent orders/payments | Form: name, contact, city, email, phone, opening balance. Table/details: contact, city, order count, lead time/on-time metrics, total purchased, payable balance, status, recent orders and payments. | Search name/city/contact; derive activity and balance. Archive rather than delete suppliers with transactions. |
| Purchase orders | `PurchaseOrder` | `/purchasing/orders` CRUD; `POST /purchasing/orders/:id/submit`, `/approve`, `/reject`, `/cancel` | Prototype form: supplier, target warehouse, first product, quantity, total. Persist `lines[]` with product, quantity, unit cost, tax/discount and line total; support optional `expectedDeliveryDate`. Table: PO reference, supplier, warehouse, created date, total, status. | Draft edits only; approval/state transitions are role-checked. Creating/approving an order does not increase stock. Reject/cancel requires a valid state and audit. |
| Goods receipts | `GoodsReceipt`, `PurchaseOrder`, `Stock`, `StockMovement` | `/purchasing/receipts` CRUD; `POST /purchasing/receipts/:id/validate` | Prototype form: purchase order, supplier, warehouse, product, quantity received, item count. Persist receipt lines. Table: reference, PO, supplier, product/lines, received quantity/date, warehouse, status. | Enforce PO authorization and remaining quantities (partial receipts allowed). Validation atomically records stock increases and movements; reject duplicates/over-receipt unless company settings explicitly allow it. |
| Customers directory & details | `Customer`, plus order, invoice, payment summaries | `/sales/customers` CRUD; `GET /sales/customers/:id` includes activity | Form: name, contact, city, email, phone. Table/details: contact, city, order count, sales, receivables, status, recent orders and payments. | Search name/city/contact; derive lifetime sales and balance. Archive customers with history rather than delete. |
| Customer quotations | `Quotation` | `/sales/quotations` CRUD; `POST /sales/quotations/:id/send`, `/accept`, `/reject`, `/convert` | Prototype form: customer, valid-until, first product, quantity, total; persist `lines[]`. Table: quote reference, customer, date, expiry, total, status. | Draft → sent → accepted/rejected → converted. Conversion creates one linked order atomically and must not duplicate. |
| Customer orders | `CustomerOrder`, `Stock` | `/sales/orders` CRUD; `POST /sales/orders/:id/confirm`, `/cancel` | Prototype form: customer, quotation reference, first product, quantity, total. Persist line items. Table: order reference, customer, date, reservation status, total, order status. | Confirmation validates availability and reserves stock atomically; prevent overselling. Cancellation releases remaining reservations. |
| Deliveries | `Delivery`, `CustomerOrder`, `Stock`, `StockMovement` | `/sales/deliveries` CRUD; `POST /sales/deliveries/:id/validate` | Prototype form: order, customer, warehouse, product, quantity, responsible/driver. Table: reference, order, customer, dispatch date, warehouse, responsible, status. Persist delivery lines. | Allow partial delivery only up to the reserved/undelivered quantity. Validation atomically deducts physical stock, reduces reservation, records movements and advances order status. |
| Customer invoices, outstanding invoices, invoice preview | `Invoice`, `CustomerOrder`, `Customer`, `CompanySettings` | `/finance/invoices` CRUD; `POST /finance/invoices/:id/validate`, `/cancel`; read invoice by reference for preview | Form: customer, order reference, due date, total (generated from order in production). Table: invoice reference, customer, issue/due dates, total, paid, balance, status. Preview also requires company identity/tax settings and invoice lines. | Calculate line totals, tax, paid and balance server-side; validated invoices are immutable except controlled cancellation/credit workflow. The current UI uses browser print, so PDF generation is not included. |
| Customer payments | `Payment` (direction `receivable`) and `Invoice` | `/finance/customer-payments` CRUD/list; recommended `POST /finance/customer-payments/:id/void` for corrections | Form: customer, invoice, method, date, amount. Table/history: reference, customer, invoice, method, date, amount. Filter by invoice. | Support partial/full payment; amount must be positive and no greater than remaining balance. Transactionally update invoice status/balance. Do not expose unrestricted edit/delete for posted payments; use audited void/reversal. |
| Supplier payments | `Payment` (direction `payable`), `Supplier`, purchase liability | Existing services declare both `/purchasing/payments` and `/finance/supplier-payments`; implement one canonical resource and a compatibility alias if needed. | Form: supplier, purchase/invoice reference, method, date, amount. Table/history: reference, supplier, payable reference, method, date, amount. | Validate outstanding payable and payment amount, update payable balance atomically, maintain audit history; posted payments should be voided/reversed, not silently deleted. |
| Financial overview | Computed invoice/payment/purchase aggregates | `GET /finance/overview?from=&to=` | UI needs open receivables, collected amount, supplier outflow, invoice count, and monthly inflow/outflow series. | Derive from company transactions and selected period; this replaces hard-coded chart series. |
| Reports hub / recent snapshots | Computed report catalog; `ReportSnapshot` only if saved reports are retained | `GET /reports`; optional `POST /reports/snapshots` and `GET /reports/snapshots/:id` | Snapshot columns: name, module, period, generated date, status. UI currently prints a report list; no saved-report generation interaction exists. | Do not fabricate report snapshots. Persist only when users can actually generate/save them. |
| Sales reports | Aggregates from orders, deliveries, invoices, customers, products | `GET /reports/sales?from=&to=&page=&pageSize=` | UI rows: customer, order count, revenue, top product, units, product sales. | Aggregate from validated records with date/company filters and stable pagination. |
| Purchases reports | Aggregates from purchase orders and receipts | `GET /reports/purchases?from=&to=&page=&pageSize=` | UI rows: supplier, PO count, average lead time, on-time rate, spend. | Derive delivery metrics from order/receipt dates and approved/received records. |
| Inventory valuation | `Stock`, `Product`, `Category`, reservations | `GET /reports/inventory?warehouseId=&asOf=` | UI rows: category, on-hand, reserved, low-stock SKUs, stock value. | Value on-hand using a documented cost method; return available separately from reserved. |
| Financial aging | `Invoice`, `Payment`, `Customer` | `GET /reports/aging?asOf=&page=&pageSize=` | UI rows: customer, current, 1–15 days, 16–30+ days, total. | Age validated outstanding balances by due date in the approved 0–30, 31–60, 61–90, and over-90-day buckets; frontend column labels will need integration updates. |
| Payment history report | `Payment`, `Customer`, `Supplier`, `Invoice` | `GET /reports/payments?direction=&from=&to=&page=&pageSize=` | Paginated posted payment rows with populated counterparty and invoice references. | Company-scoped; excludes voided payments and supports receivable/payable filtering. |
| Company settings | `CompanySettings` (one per company) and `Company` | `/administration/company` GET/PATCH | Form: company, tax ID, address, phone, finance email, currency, VAT rate, invoice prefix, notes. | Admin-only. Validate TND and tax settings; persist settings used by invoices and references. |
| Users & roles | `User`, `Role`, company membership | `/administration/users` CRUD; `/administration/roles` CRUD or permission updates; invite/activate endpoints as needed | Form: name, email, role, warehouse scope. Table: name, email, role, warehouse scope, status. | Admin-only; users are company-scoped; enforce least privilege and warehouse-level scope. Never allow the client to assign company ownership or elevate its own role. |
| Notifications | `Notification`, `CompanySettings.notificationPreferences` | `/administration/notifications` GET/PATCH; `POST /administration/notifications/:id/read`; `POST /administration/notifications/read-all` | Rows: title, module/category, date, unread/read. UI switches: in-app, email, low-stock, payment, delivery preferences. | Each notification belongs to a company and optional user. Update read state and persist preferences; only send email after a delivery mechanism is selected. |
| Subscription & billing history | `Subscription`, `SubscriptionReceipt` (if subscription management is in product scope) | `/administration/subscription` GET; provider-specific checkout/manage routes only after billing provider decision | UI shows plan, price, next billing date, masked method, contact, receipt history. | Current UI values are static demo content. Do not collect payment details or claim a successful charge; checkout explicitly says no payment is collected. |
| Create account / verify / login / forgot password | `User`, `Company`, `Role`, `CompanySettings`; short-lived verification/reset tokens | `POST /auth/register`, `POST /auth/verify-email`, `POST /auth/login`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/logout`, `GET /auth/me`, `PATCH /auth/profile`, `POST /auth/change-password` | Registration UI: name, company, email, password, confirmation, phone, terms acceptance. Verify: email + six-digit code. Login: email/password. Forgot: email. Company setup: name, tax ID, address, phone, first warehouse, currency. Checkout query: plan and monthly/yearly; billing form contains company/email/address and a prototype method selector. | Hash passwords; rate-limit login/register/reset/verification; return generic reset responses; expire and single-use verification/reset tokens. Create company/admin/initial warehouse in a transaction. No real subscription charge until a payment provider is selected. |

### UI actions that require explicit workflow endpoints

`ResourcePage.jsx` currently applies business actions directly to local records:

- Purchase order action navigates to receipts; receipt confirmation updates stock.
- Quotation action progresses draft → sent → accepted → converted.
- Order confirmation marks a reservation without checking availability.
- Delivery confirmation deducts stock.
- Transfer completion deducts stock but does not model both warehouses.
- Count approval simply marks all items counted.
- Invoice action navigates to payment entry.
- Payment edit/delete adjusts mock balances without durable accounting controls.

The backend must implement these as explicit, authorized, transaction-safe service
operations rather than generic CRUD. UI integration must call those operation
routes and present resulting states/errors.

## 3. Proposed MongoDB model and relationships

Every tenant-owned document has an indexed `companyId`. Authorization derives
that scope from the authenticated membership; a request body/query `companyId`
is ignored or rejected. Add timestamps, status enums, validation, and compound
indexes appropriate to access patterns.

| Model / collection | Main relationships and fields |
|---|---|
| `Company` | Tenant identity, legal/tax details, contact and active status. Parent of every company-owned record. |
| `User` | `companyId`, name/email, password hash, role reference, warehouse scope, active/verified state. Unique normalized email within the selected account policy. Never return hash/tokens. |
| `Role` | Company or system role, name, permission set. Seed Admin, Manager, Accountant, Sales and Warehouse permissions; allow authorized per-company configuration. |
| `CompanySettings` | Unique per `companyId`; currency (TND), VAT/default tax, document prefixes, company invoice identity, notification preferences and business rules (e.g. over-receipt). |
| `Warehouse` | `companyId`, name/code, address/city, manager and status. Used by stock, transfers, counts, receipts and deliveries. |
| `Category` | `companyId`, name/code, status. Referenced by products. Derive product counts and stock valuation. |
| `Product` | `companyId`, SKU/barcode, name, `categoryId`, purchase/selling prices, unit, reorder/minimum threshold, status. Compound unique SKU/barcode indexes within company. |
| `Stock` | `companyId`, `productId`, `warehouseId`, on-hand and reserved quantities. Unique compound key `(companyId, productId, warehouseId)`; available = on-hand − reserved. |
| `StockMovement` | Append-only `companyId`, product/warehouse, signed quantity, movement type, source entity/reference, actor, timestamp and optional cost snapshot. Index company/date, product/date and warehouse/date. |
| `StockTransfer` | `companyId`, source/destination warehouses, product lines, status, actor/timestamps; creates paired movements on completion. |
| `InventoryCount` | `companyId`, warehouse, status, scheduled date, counted product lines, expected/count quantities, variance, reconciliation actor/time; reconciliation emits movements. |
| `Supplier` | `companyId`, contact details, status and optional opening payable. Orders, receipts, and payable payments reference it. Derive purchase count, spend, lead time and balance. |
| `PurchaseOrder` | `companyId`, public reference, `supplierId`, `warehouseId`, line snapshots (product, quantity, cost, tax/discount), totals, status and approval audit. |
| `GoodsReceipt` | `companyId`, `purchaseOrderId`, supplier/warehouse, received lines/quantities and status. Validation updates `Stock` and appends `StockMovement` atomically. |
| `Customer` | `companyId`, contact details, status and optional opening receivable. Orders, invoices and receivable payments reference it. Derive sales and balance. |
| `Quotation` | `companyId`, customer, line snapshots, totals, expiry, status, and conversion reference. |
| `CustomerOrder` | `companyId`, customer/optional quotation, line items, warehouse allocation, totals, reservation/delivery state and confirmation audit. |
| `Delivery` | `companyId`, order, warehouse, line quantities, responsible person, dispatch/delivery status and validation audit. Validation emits stock movements and releases reservations. |
| `Invoice` | `companyId`, customer/order, public number, immutable line/tax/total snapshots, issue/due dates, status and derived paid/balance values. |
| `Payment` | `companyId`, public reference, direction (receivable/payable), customer or supplier, invoice or payable source, amount, method, date, status, actor and reversal audit. Prefer this shared collection over separate customer/supplier payment schemas; enforce direction-specific references. |
| `Notification` | `companyId`, optional target user, category/title/body, related entity, read state and timestamps. |
| `Subscription` / `SubscriptionReceipt` | Optional company plan/current period and receipt history. Payment-provider fields must be tokenized/provider references only; never raw card data. |
| `ReportSnapshot` | Optional saved report definition/parameters and generated metadata only if the product supports saved exports. Operational reports should otherwise be aggregated from source records. |
| `ReferenceSequence` | Company-scoped counters for readable public references (e.g. `PO-2026-...`), atomically incremented to avoid duplicate document IDs. |

TND has three fractional digits. Store monetary values as integer millimes (or
another consistently validated exact-decimal representation), perform server-side
rounding at defined line/tax boundaries, and convert to numeric TND values in the
API response for the existing `formatTnd` UI. Never use binary floating-point
arithmetic as the accounting source of truth.

Use MongoDB transactions for multi-document operations; MongoDB Atlas must run
with a replica set/sharded deployment that supports transactions. If transactions
are unavailable, fail clearly rather than returning success after partial writes.
Add idempotency/state checks for receipt validation, order reservation, delivery,
transfer/count reconciliation, invoice validation, payment posting and payment
reversal.

## 4. API and response conventions

- Prefix: `/api/v1`; retain current resource paths (for example
  `/api/v1/inventory/products`) to match existing service declarations.
- Authenticated requests: bearer access token; derive user, company, role and
  warehouse scope from verified server-side claims/membership.
- Generic list filters: `page`, `pageSize`, `search`, `status`, `from`, `to`,
  and resource-specific filters such as `warehouseId`, `customerId`,
  `supplierId`, `productId`, `invoiceId`, or `purchaseOrderId`.
- Cap `pageSize`; whitelist sortable fields and query operators; do not pass
  client filters directly into MongoDB query objects.
- Successful single-resource response: `{ item }`; list response:
  `{ items, pagination }`; action responses return the updated resource and
  derived totals.
- Use standard HTTP status codes: `201` create, `200` read/update/action,
  `204` only when a response body is intentionally absent, `400` validation,
  `401` unauthenticated, `403` forbidden, `404` not found in tenant scope,
  `409` conflicting state/duplicate, and `422` business-rule violation.
- Preserve the frontend's `id`, labels and date/number conventions through
  serializers; do not leak internal hashes, verification/reset tokens, or
  unrelated tenant data.

## 5. Implementation plan (approval required before code)

1. **Foundation and contract** — confirm this mapping; create the JavaScript
   ES-module Express project, environment validation, MongoDB connection,
   app/server split, security middleware, error/response utilities and API
   version router.
2. **Identity and tenancy** — implement Company, User, Role, registration,
   email verification/reset-token architecture, login/logout/me/profile,
   authentication, permission checks, company/warehouse scoping and tests.
3. **Reference data and inventory** — implement settings, warehouses,
   categories, products, per-warehouse stock, movement audit, transfer and
   inventory-count workflows with transaction tests.
4. **Purchasing** — suppliers, purchase orders and approvals, partial receipts,
   validation, stock updates and supplier payable records.
5. **Sales** — customers, quotations/conversion, order confirmation and stock
   reservations, partial delivery and physical stock deduction.
6. **Finance** — invoice calculation/validation, customer and supplier payment
   posting/reversal, balances, aging and TND precision tests.
7. **Administration and insights** — company preferences, roles/users,
   notifications, subscription metadata if retained, dashboard and report
   aggregates.
8. **Contracts and verification** — OpenAPI for all implemented routes,
   Postman collection, Jest/Supertest tests (including tenant isolation,
   permissions, validation, state transitions and transaction failures), then
   build/run verification.
9. **Frontend integration handoff** — after backend completion and separate
   approval to change the frontend, replace mock/auth state with the existing
   service clients and align form payloads/response adapters. No frontend files
   are included in this design-phase change.

### Approved implementation decisions

- **Email:** Nodemailer with environment-configured SMTP. Verification, reset,
  and business notifications are supported; local development can use a test
  SMTP sink such as Mailpit.
- **Sessions:** Short-lived JWT access tokens are returned in JSON. Rotating
  refresh tokens are stored hashed and sent using HttpOnly cookies. Logout,
  password changes, and resets revoke refresh and access sessions.
- **Payments:** No external payment gateway. Authorized finance staff enter
  payments manually using cash, bank transfer, or cheque.
- **Inventory costing:** Weighted-average cost is tracked per product and
  warehouse. Accounting values are integer millimes.
- **Aging:** Outstanding balances use 0–30, 31–60, 61–90, and over-90-day
  buckets.
- **Over-receipt:** Disabled by default. An exception requires explicit
  approval by an Admin or Manager and is recorded in the receipt audit trail.
- **Reports:** Operational and financial reports cover stock valuation and
  movements, purchases, sales, revenue, outstanding invoices, and aging.
- **Subscription history:** Out of scope for the current ERP release; no
  subscription-payment provider or payment-card data is integrated.

## 6. Audit findings, live endpoints, and integration boundary

### Architecture observed

- Backend: Express ES modules, Mongoose models, Zod request validation, bearer
  JWT authentication, and separate `manager` and `warehouse` routers.
- Frontend: Vite/React, role-specific resource pages, `managerService` and
  `warehouseService`, plus mock repositories still used by dashboard,
  notification, finance, report, and fallback screens.
- Tenant ownership is generally derived from the authenticated user's
  `companyId`. Product SKU and stock-level compound indexes are company-scoped.
  Products are separate from physical stock, and stock is keyed by company,
  product, and warehouse.

### Routes actually mounted

The active API exposes `/api/v1/auth`, `/api/v1/admin`, `/api/v1/support`,
`/api/v1/manager`, and `/api/v1/warehouse`. The legacy ERP router is commented
out in `src/app.js`. Accordingly, the `/inventory`, `/sales`, `/purchasing`,
`/finance`, and `/reports` endpoints listed in the target design and generated
OpenAPI document are not live under those paths.

| Capability | Active paths | Authorization |
|---|---|---|
| Catalog and warehouses | `/manager/products`, `/categories`, `/warehouses` (GET/POST/PATCH); `/warehouse/products`, `/categories`, `/warehouses` (read) | Manager for writes; Manager or Warehouse for reads, company-scoped |
| Stock supervision | `/manager/stock` (warehouse/category/product/status filters), `/stock/alerts`, `/movements`, `/adjustments` and adjustment review actions | Manager |
| Warehouse inventory | `/warehouse/stock` (warehouse/category/product/status filters), `/stock/opening`, `/reservations`, `/movements`, `/stock/alerts`, `/products/:id/locations` | Manager company-wide; Warehouse restricted to assigned active warehouses |
| Warehouse assignments | `GET /manager/users?warehouseId=...`; `GET/PATCH /manager/users/:id`; `PATCH /manager/users/warehouses/:id/employees` for atomic bulk assign/remove; PATCH accepts `warehouseIds` for Warehouse-role employees | Manager; assignments require an active employee and unique active warehouses in the same company |
| Receipts and deliveries | `/warehouse/purchase-orders`, `/receipts`, `/receipts/:id/validate`, `/orders-to-deliver`, `/deliveries`, `/deliveries/:id/validate` | Manager or Warehouse; Warehouse is scoped to assigned active warehouses |
| Counts and transfers | `/warehouse/counts`, `/counts/:id`, `/counts/:id/submit`, `/transfers`, `/transfers/:id/confirm`, `/transfers/:id/cancel` | Manager or Warehouse; Warehouse must be assigned to the relevant warehouse(s) |
| Invitations | `/auth/invitations` and invitation acceptance routes | Manager or Admin for invitation management |

`DELETE` routes for categories, products, or warehouses are not mounted; the
catalog APIs support status updates instead. A deactivated employee has
warehouse assignments cleared, so reactivation does not restore access
implicitly.

### Implemented and corrected in this audit

- Product creation in the manager catalog does not create stock. Minimum stock
  remains an alert threshold.
- Added manager-side multi-warehouse assignment for existing Warehouse-role
  employees, with same-company/active-warehouse validation and duplicate
  prevention; the employee list returns assigned warehouse names and can be
  filtered by warehouse. Bulk warehouse-detail assignments run in a MongoDB
  transaction.
- Added Warehouse details with Overview, Assigned Employees, Inventory, and
  Stock Movements tabs. Assignment and removal use the existing
  `User.warehouseIds` relationship.
- Added transactional initial-stock registration at
  `POST /warehouse/stock/opening`. It creates a unique company/product/warehouse
  Stock row and an `opening` StockMovement together; duplicate openings are
  rejected. Product records remain shared across warehouses.
- Enriched Manager and Warehouse stock levels with category, minimum, available
  quantity, and `IN_STOCK`/`LOW_STOCK`/`OUT_OF_STOCK` status; added corresponding
  filters and explicit empty/unassigned states in the frontend.
- Applied assigned-active-warehouse filtering to Warehouse catalog/stock,
  movements, alerts, counts, receipts, deliveries, and transfers. Mutations
  against unassigned warehouses are rejected.
- Delivery validation now requires both sufficient physical stock and an equal
  or greater reserved quantity before reducing stock and releasing reservation.
- Added Manager UI actions to activate/deactivate products, categories, and
  warehouses.

### Remaining gaps and risks

1. **Sales and purchase order APIs are absent from the mounted manager API.**
   `managerService` still calls paths such as `/manager/quotations`,
   `/manager/orders`, `/manager/purchase-orders`, and `/manager/invoices`, but
   no active manager routes implement them. Warehouse receipt/delivery screens
   therefore have no live order-creation workflow.
2. **Full UI/API integration is incomplete.** Several non-inventory pages still
   use mock data, and Manager sales/purchasing/finance pages target unmounted
   endpoints. The existing prototype still contains static select choices and
   sample data in fallback pages.
3. **The OpenAPI document and old API tests describe the disabled legacy
   routes.** Baseline `npm test -- --runInBand` fails 8 tests because paths and
   auth contracts do not match the mounted API; the frontend production build
   succeeds.
4. **Other active inventory workflows are not transaction-backed.** Opening
   stock and bulk employee assignment use MongoDB transactions, but some
   receipt, delivery, and transfer handlers still use compensating updates.
   A partial failure during multi-line processing can leave inconsistent data.
5. **No complete functional test suite exists for the requested end-to-end
   catalogue → receipt → quotation → reservation → delivery → invoice flow.**
   The focused warehouse authorization, assignment, and reservation tests
   cover warehouse access, assignment, opening stock, stock-level filters, and
   reservation limits.
6. **Over-receipt is a company-wide switch, not an approval workflow.** When
   `allowOverReceipt` is enabled, receipt validation permits excess quantities
   without a per-receipt Manager approval record.

The new warehouse tests can be run with
`npm test -- --runInBand tests/warehouse-access.test.js` from
`stockerp-backend`. The remaining gaps should be implemented as separate
modules, starting with the mounted sales/purchasing APIs and transaction
boundaries, before claiming the end-to-end workflow is complete.
