const apiPaths = [
  ["/auth/register", ["post"], "Create a company, administrator, first warehouse, and send a verification email.", false],
  ["/auth/verify-email", ["post"], "Verify the email address with its one-time code.", false],
  ["/auth/login", ["post"], "Sign in and receive an access token; the refresh token is set as an HttpOnly cookie.", false],
  ["/auth/refresh", ["post"], "Rotate the refresh token cookie and issue a new access token.", false],
  ["/auth/logout", ["post"], "Revoke the current refresh token and clear its cookie.", true],
  ["/auth/forgot-password", ["post"], "Request a single-use password reset link.", false],
  ["/auth/reset-password", ["post"], "Set a new password with a valid reset token.", false],
  ["/auth/me", ["get"], "Return the current authenticated user.", true],
  ["/auth/profile", ["patch"], "Update the current user's profile.", true],
  ["/auth/change-password", ["post"], "Change the current user's password and revoke refresh sessions.", true],
  ["/dashboard", ["get"], "Return company-scoped dashboard statistics and recent activity.", true],
  ["/dashboard/sales", ["get"], "Return monthly sales and purchase series.", true],
  ["/inventory/products", ["get", "post"], "List or create company products.", true],
  ["/inventory/products/{id}", ["get", "patch", "delete"], "Read, update, or archive a product.", true],
  ["/inventory/categories", ["get", "post"], "List or create product categories.", true],
  ["/inventory/categories/{id}", ["get", "patch", "delete"], "Read, update, or archive a category.", true],
  ["/inventory/warehouses", ["get", "post"], "List or create warehouses.", true],
  ["/inventory/warehouses/{id}", ["get", "patch", "delete"], "Read, update, or archive a warehouse.", true],
  ["/inventory/stock", ["get"], "Read on-hand, reserved, and available stock.", true],
  ["/inventory/stock/low", ["get"], "List products at or below their reorder threshold.", true],
  ["/inventory/stock/valuation", ["get"], "Return inventory valuation by product/category using weighted-average cost.", true],
  ["/inventory/stock/{productId}", ["get"], "Read stock by product and warehouse.", true],
  ["/inventory/movements", ["get"], "Read the append-only stock movement audit history.", true],
  ["/inventory/movements/{id}", ["get"], "Read a stock movement.", true],
  ["/inventory/adjustments", ["post"], "Record an authorized stock adjustment and its audit movement.", true],
  ["/inventory/transfers", ["get", "post"], "List or create inter-warehouse stock transfers.", true],
  ["/inventory/transfers/{id}", ["get", "patch", "delete"], "Read or cancel a draft transfer.", true],
  ["/inventory/transfers/{id}/complete", ["post"], "Complete a transfer atomically and record both movements.", true],
  ["/inventory/counts", ["get", "post"], "List or create physical inventory counts.", true],
  ["/inventory/counts/{id}", ["get", "patch", "delete"], "Read or cancel a draft inventory count.", true],
  ["/inventory/counts/{id}/reconcile", ["post"], "Reconcile a physical count and record variance movements.", true],
  ["/purchasing/suppliers", ["get", "post"], "List or create suppliers.", true],
  ["/purchasing/suppliers/{id}", ["get", "patch", "delete"], "Read supplier details, update, or archive.", true],
  ["/purchasing/orders", ["get", "post"], "List or create draft purchase orders; expectedDeliveryDate is optional.", true],
  ["/purchasing/orders/{id}", ["get", "patch", "delete"], "Read or update a draft purchase order.", true],
  ["/purchasing/orders/{id}/submit", ["post"], "Submit a draft purchase order.", true],
  ["/purchasing/orders/{id}/approve", ["post"], "Approve a submitted purchase order.", true],
  ["/purchasing/orders/{id}/reject", ["post"], "Reject a submitted purchase order.", true],
  ["/purchasing/orders/{id}/cancel", ["post"], "Cancel an eligible purchase order.", true],
  ["/purchasing/receipts", ["get", "post"], "List or create goods receipts.", true],
  ["/purchasing/receipts/{id}", ["get", "patch", "delete"], "Read or cancel a draft goods receipt.", true],
  ["/purchasing/receipts/{id}/validate", ["post"], "Validate receipt atomically, update stock/WAC and supplier payable.", true],
  ["/purchasing/payments", ["get", "post"], "Compatibility alias for manual supplier payments.", true],
  ["/purchasing/payments/{id}/void", ["post"], "Void a supplier payment with a reason.", true],
  ["/sales/customers", ["get", "post"], "List or create customers.", true],
  ["/sales/customers/{id}", ["get", "patch", "delete"], "Read customer details, update, or archive.", true],
  ["/sales/quotations", ["get", "post"], "List or create quotations.", true],
  ["/sales/quotations/{id}", ["get", "patch", "delete"], "Read or update a quotation.", true],
  ["/sales/quotations/{id}/send", ["post"], "Send a draft quotation.", true],
  ["/sales/quotations/{id}/accept", ["post"], "Accept a sent quotation.", true],
  ["/sales/quotations/{id}/reject", ["post"], "Reject a sent quotation.", true],
  ["/sales/quotations/{id}/convert", ["post"], "Convert an accepted quotation into one customer order.", true],
  ["/sales/orders", ["get", "post"], "List or create customer orders.", true],
  ["/sales/orders/{id}", ["get", "patch", "delete"], "Read or cancel/update a draft order.", true],
  ["/sales/orders/{id}/confirm", ["post"], "Confirm an order and reserve stock atomically.", true],
  ["/sales/orders/{id}/cancel", ["post"], "Cancel an eligible order and release remaining reservations.", true],
  ["/sales/deliveries", ["get", "post"], "List or create partial deliveries.", true],
  ["/sales/deliveries/{id}", ["get", "patch", "delete"], "Read or cancel a draft delivery.", true],
  ["/sales/deliveries/{id}/validate", ["post"], "Validate a delivery, deduct stock, release reservations, and update order state.", true],
  ["/finance/invoices", ["get", "post"], "List or create draft customer invoices.", true],
  ["/finance/invoices/{id}", ["get", "patch", "delete"], "Read or cancel a draft invoice.", true],
  ["/finance/invoices/{id}/validate", ["post"], "Validate an invoice and establish its receivable balance.", true],
  ["/finance/invoices/{id}/cancel", ["post"], "Cancel an invoice under finance controls.", true],
  ["/finance/customer-payments", ["get", "post"], "List or manually record customer payments.", true],
  ["/finance/customer-payments/{id}", ["get"], "Read a customer payment.", true],
  ["/finance/customer-payments/{id}/void", ["post"], "Void a customer payment and reverse its invoice balance.", true],
  ["/finance/supplier-payments", ["get", "post"], "List or manually record supplier payments.", true],
  ["/finance/supplier-payments/{id}", ["get"], "Read a supplier payment.", true],
  ["/finance/supplier-payments/{id}/void", ["post"], "Void a supplier payment and restore the payable.", true],
  ["/finance/overview", ["get"], "Return company-scoped financial aggregates.", true],
  ["/reports", ["get"], "List available operational and financial reports.", true],
  ["/reports/sales", ["get"], "Aggregate sales performance by customer.", true],
  ["/reports/purchases", ["get"], "Aggregate purchase spend by supplier.", true],
  ["/reports/inventory", ["get"], "Return inventory levels and weighted-average valuation.", true],
  ["/reports/aging", ["get"], "Return receivables in 0-30, 31-60, 61-90, and over-90-day buckets.", true],
  ["/reports/movements", ["get"], "Return stock movement audit report.", true],
  ["/reports/financial", ["get"], "Return financial aggregates and monthly cashflow.", true],
  ["/reports/payments", ["get"], "Return paginated company-scoped posted payment history; optionally filter direction, from and to.", true],
  ["/administration/company", ["get", "patch"], "Read or update company identity, tax, invoice and notification settings.", true],
  ["/administration/users", ["get", "post"], "List or create company users.", true],
  ["/administration/users/{id}", ["get", "patch", "delete"], "Read, update, or deactivate a company user.", true],
  ["/administration/roles", ["get"], "List company roles.", true],
  ["/administration/roles/{id}", ["patch"], "Update a role permission set.", true],
  ["/administration/notifications", ["get", "patch"], "List notifications or update company notification preferences.", true],
  ["/administration/notifications/read-all", ["post"], "Mark all visible notifications as read.", true],
  ["/administration/notifications/{id}/read", ["post"], "Mark one notification as read.", true],
  ["/administration/notifications/{id}", ["patch"], "Update notification read state.", true],
];

const paths = {};
for (const [path, methods, description, secured] of apiPaths) {
  paths[path] = {};
  for (const method of methods) {
    const pathParameters = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({
      name: match[1],
      in: "path",
      required: true,
      schema: { type: "string" },
      description: `${match[1]} may be a MongoDB ObjectId or the resource's public reference.`,
    }));
    const isList = method === "get" && pathParameters.length === 0
      && !["/auth/me", "/finance/overview", "/administration/company"].includes(path);
    const queryParameters = isList
      ? ["page", "pageSize", "search", "status", "from", "to"].map((name) => ({
        name, in: "query", required: false, schema: { type: name === "page" || name === "pageSize" ? "integer" : "string" },
      }))
      : [];
    const noBodyPaths = [
      "/auth/refresh", "/auth/logout", "/inventory/transfers/{id}/complete",
      "/sales/quotations/{id}/send", "/sales/quotations/{id}/accept",
      "/sales/quotations/{id}/reject", "/sales/quotations/{id}/convert",
      "/sales/orders/{id}/confirm", "/sales/orders/{id}/cancel",
      "/sales/deliveries/{id}/validate", "/finance/invoices/{id}/validate",
      "/administration/notifications/read-all", "/administration/notifications/{id}/read",
    ];
    const hasBody = method === "post" || method === "patch";
    const bodyOptional = path.includes("{id}/") || noBodyPaths.includes(path);
    const createRequest = method === "post" && !path.includes("{")
      && !["/auth/login", "/auth/verify-email", "/auth/forgot-password", "/auth/reset-password"].includes(path);
    const successStatus = createRequest ? "201" : "200";
    paths[path][method] = {
      summary: description,
      description,
      tags: [path.split("/")[1]],
      ...(pathParameters.length || queryParameters.length ? { parameters: [...pathParameters, ...queryParameters] } : {}),
      ...(path === "/auth/refresh"
        ? { security: [{ refreshCookie: [] }] }
        : secured ? { security: [{ bearerAuth: [] }] } : {}),
      ...(hasBody
        ? { requestBody: { required: !bodyOptional, content: { "application/json": { schema: { type: "object", additionalProperties: true } } } } }
        : {}),
      responses: {
        [successStatus]: {
          description: "Request completed.",
          content: { "application/json": { schema: isList ? { $ref: "#/components/schemas/PaginatedItems" } : { type: "object" } } },
        },
        "400": { description: "Validation failed." },
        "401": { description: "Authentication required." },
        "403": { description: "Insufficient permission." },
        "404": { description: "Record not found in the authenticated company." },
        "409": { description: "Conflicting state or duplicate record." },
        "422": { description: "Business rule violation." },
      },
    };
  }
}

export const openapi = {
  openapi: "3.0.3",
  info: {
    title: "STOCKERP API",
    version: "1.0.0",
    description: "Company-isolated ERP API. TND monetary amounts are returned to three decimal places. Critical workflows require MongoDB transactions.",
  },
  servers: [{ url: "/api/v1" }],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      refreshCookie: { type: "apiKey", in: "cookie", name: "stockerp_refresh" },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message"],
            properties: { code: { type: "string" }, message: { type: "string" }, details: { type: "array", items: { type: "object" } } },
          },
        },
      },
      PaginatedItems: {
        type: "object",
        properties: {
          items: { type: "array", items: { type: "object" } },
          pagination: {
            type: "object",
            properties: { page: { type: "integer" }, pageSize: { type: "integer" }, total: { type: "integer" }, pages: { type: "integer" } },
          },
        },
      },
    },
  },
  paths,
};
