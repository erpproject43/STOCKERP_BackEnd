# STOCKERP backend

Company-isolated REST API for the STOCKERP React application. Built with
Node.js ES modules, Express, MongoDB/Mongoose, JWT, Zod, Nodemailer, Jest, and
Supertest.

## Requirements and local setup

- Node.js 20 or newer.
- MongoDB Atlas or a local MongoDB instance. The currently mounted manager and
  warehouse routers do not yet use MongoDB sessions/transactions; do not treat
  multi-document stock writes as atomic.
- A development SMTP sink such as Mailpit (`127.0.0.1:1025`, web inbox on
  `8025`) for verification/reset messages.

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

Set `MONGODB_URI` to your MongoDB URI and set a random `JWT_SECRET` of at least
32 characters. Configure `CLIENT_URL` to the frontend origin. For local email
testing, use Mailpit or another test SMTP server; no external email provider or
billing gateway is selected by default.

Useful URLs:

- `GET /health`
- `GET /openapi.json`
- `GET /docs`
- API root: `/api/v1`

Run automated tests with `npm test`. The focused warehouse authorization and
reservation tests use an in-memory MongoDB replica set. The older `api.test.js`
still targets the disabled legacy `/inventory`, `/sales`, and `/purchasing`
routes and currently fails against the mounted API.

## Security and tenancy

- All ERP endpoints require a bearer access token. The short-lived access JWT
  is returned from login/refresh; a rotating refresh token is stored as a hash
  and sent only in an HttpOnly, SameSite=Lax cookie.
- Every resource query derives `companyId` from the authenticated user. Client
  `companyId`, actor, status, and reference fields are rejected when supplied.
- Warehouse-scoped users are restricted to assigned active locations on
  warehouse inventory routes and stock workflows. Managers can assign existing
  active Warehouse-role employees from Warehouse details or Users & Roles;
  bulk changes from Warehouse details are transactional.
- Initial stock is recorded through `POST /api/v1/warehouse/stock/opening`.
  The Stock level and its `opening` StockMovement are committed in one MongoDB
  transaction; a product can have one Stock level per company and warehouse.
- Stock-level endpoints support warehouse, category, product, search, and
  status filters and return physical, reserved, available, minimum, and status
  values.
- Authentication endpoints are rate-limited. Passwords and one-time tokens
  are hashed at rest; error responses do not disclose reset-account existence.
- SMTP is configurable through environment variables. Email delivery failures
  surface as API errors rather than silently succeeding.

## Implemented workflow rules

- Product records are separate from physical stock. Creating a product does
  not change inventory; stock levels are keyed by company, product, and
  warehouse.
- Stock valuation uses weighted-average cost per product and warehouse.
- Supplier receipt drafts do not change stock until validated; partial receipts
  are supported. Over-receipt is controlled by the company-wide
  `allowOverReceipt` setting, not a per-receipt approval workflow.
- Warehouse delivery validation deducts physical stock only when the same
  quantity is reserved. The manager-side order confirmation/cancellation APIs
  are not currently mounted, so the complete sales reservation workflow is not
  available.
- Inventory counts submit differences as adjustments for Manager review.

Finance posting, payment processing, and receivables aging are not part of the
currently mounted manager/warehouse API.

## Active API modules

| Module | Key paths |
|---|---|
| Auth | `/api/v1/auth/login`, `/refresh`, `/logout`, `/me`, `/forgot-password`, `/reset-password`, `/invitations` |
| Manager catalog | `/api/v1/manager/products`, `/categories`, `/warehouses`, `/users` |
| Manager stock | `/api/v1/manager/stock` (warehouse/category/product/status filters), `/stock/alerts`, `/movements`, `/adjustments` |
| Warehouse | `/api/v1/warehouse/products`, `/warehouses`, `/stock` (warehouse/category/product/status filters), `/stock/opening`, `/movements`, `/counts`, `/receipts`, `/deliveries`, `/transfers` |
| Admin/support | `/api/v1/admin/*`, `/api/v1/support/*` |

The legacy `/inventory`, `/purchasing`, `/sales`, `/finance`, and `/reports`
routes are described in the generated OpenAPI document but are not mounted.
See [API_MAPPING.md](./API_MAPPING.md) for audited live routes and workflow
status.

## Frontend integration status

Authentication and the Manager/Warehouse inventory screens use API services,
but integration remains partial. Manager sales, purchasing, and finance pages
call routes that are not mounted; several dashboard, report, notification, and
fallback views still use mock data. See [API_MAPPING.md](./API_MAPPING.md) for
the current gaps and validation results.
