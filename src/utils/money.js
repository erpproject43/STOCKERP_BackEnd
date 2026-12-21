import { ApiError } from "./errors.js";

export function toMillis(value, field = "amount") {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new ApiError(400, "INVALID_AMOUNT", `${field} must be a non-negative number.`);
  }
  return Math.round((amount + Number.EPSILON) * 1000);
}

export function fromMillis(value = 0) {
  return Number((Number(value) / 1000).toFixed(3));
}

export function calculateLine(line) {
  const quantity = Number(line.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new ApiError(400, "INVALID_QUANTITY", "quantity must be a positive number.");
  }
  const unitPriceMillis = toMillis(line.unitPrice ?? line.unitCost ?? 0, "unitPrice");
  const discountMillis = toMillis(line.discount ?? 0, "discount");
  const taxRate = Number(line.taxRate ?? 0);
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
    throw new ApiError(400, "INVALID_TAX_RATE", "taxRate must be between 0 and 100.");
  }
  const subtotalMillis = Math.max(0, Math.round(quantity * unitPriceMillis) - toMillis(line.discount ?? 0, "discount"));
  const taxMillis = Math.round(subtotalMillis * taxRate / 100);
  return {
    quantity,
    unitPriceMillis,
    discountMillis,
    taxRate,
    subtotalMillis,
    taxMillis,
    totalMillis: subtotalMillis + taxMillis,
  };
}

export function calculateTotals(lines = []) {
  const totals = lines.reduce((result, line) => {
    const calculated = calculateLine(line);
    result.subtotalMillis += calculated.subtotalMillis;
    result.taxMillis += calculated.taxMillis;
    result.totalMillis += calculated.totalMillis;
    return result;
  }, { subtotalMillis: 0, taxMillis: 0, totalMillis: 0 });
  return {
    ...totals,
    subtotal: fromMillis(totals.subtotalMillis),
    tax: fromMillis(totals.taxMillis),
    total: fromMillis(totals.totalMillis),
  };
}

export function weightedAverageCost(onHand, averageCostMillis, incoming, incomingCostMillis) {
  const existingValue = Math.max(0, onHand) * Math.max(0, averageCostMillis);
  const incomingValue = incoming * incomingCostMillis;
  const quantity = onHand + incoming;
  return quantity > 0 ? Math.round((existingValue + incomingValue) / quantity) : 0;
}
