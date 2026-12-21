import { describe, expect, it } from "@jest/globals";
import { calculateLine, calculateTotals, fromMillis, toMillis, weightedAverageCost } from "../src/utils/money.js";

describe("TND monetary arithmetic", () => {
  it("uses integer millimes and rounds to three fractional digits", () => {
    expect(toMillis(12.345)).toBe(12345);
    expect(toMillis(12.3456)).toBe(12346);
    expect(fromMillis(12346)).toBe(12.346);
  });

  it("calculates line discounts, taxes, and totals in integer millimes", () => {
    expect(calculateLine({ quantity: 3, unitPrice: 1.111, discount: 0.111, taxRate: 19 })).toMatchObject({
      subtotalMillis: 3222,
      taxMillis: 612,
      totalMillis: 3834,
    });
    expect(calculateTotals([
      { quantity: 3, unitPrice: 1.111, discount: 0.111, taxRate: 19 },
      { quantity: 2, unitPrice: 2, taxRate: 0 },
    ])).toMatchObject({ subtotal: 7.222, tax: 0.612, total: 7.834 });
  });

  it("computes weighted-average stock cost without floating-point accounting", () => {
    expect(weightedAverageCost(4, 1500, 2, 2100)).toBe(1700);
    expect(weightedAverageCost(0, 0, 3, 1250)).toBe(1250);
  });

  it("rejects negative and non-finite amounts", () => {
    expect(() => toMillis(-0.001)).toThrow("non-negative");
    expect(() => toMillis(Number.NaN)).toThrow("non-negative");
  });
});
