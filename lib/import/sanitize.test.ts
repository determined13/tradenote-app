import { describe, expect, it } from "vitest";
import { currencyMismatch, sanitizeAmount, sanitizeLot, sanitizePrice, sanitizeTrade } from "./sanitize";

describe("sanitizeAmount", () => {
  it("reads every Rupiah layout MT5 uses as whole rupiah", () => {
    for (const [text, value] of [
      ["150 000", 150000],
      ["-2 450 000", -2450000],
      ["150.000", 150000],
      ["-250.000", -250000],
      ["150,000.00", 150000],
      ["1.552.145,32", 1552145],
      ["Rp 4.984.620", 4984620],
      ["+50 000", 50000],
      ["−350,000", -350000],
      ["(1 500)", -1500],
      ["150 000.00", 150000],
      ["2 450 000", 2450000],
      ["0", 0],
    ] as const) {
      expect(sanitizeAmount(text, "IDR"), text).toBe(value);
    }
    expect(sanitizeAmount(150000, "IDR")).toBe(150000);
    // A fraction means the number was cut at the thousands dot ("-2.450" → -2.45): reject, never guess.
    expect(sanitizeAmount(-2.45, "IDR")).toBeNull();
    expect(sanitizeAmount(150.5, "IDR")).toBeNull();
  });

  it("keeps dollar and cent amounts with decimals", () => {
    expect(sanitizeAmount("-10.40", "USD")).toBe(-10.4);
    expect(sanitizeAmount("1,207.50", "USD")).toBe(1207.5);
    expect(sanitizeAmount("1 207.50", "USC")).toBe(1207.5);
    expect(sanitizeAmount("12,50", "USD")).toBe(12.5);
    expect(sanitizeAmount("1,207", "USD")).toBe(1207);
    expect(sanitizeAmount(-6, "USD")).toBe(-6);
  });

  it("refuses text that is not an amount", () => {
    for (const bad of ["", "-", "abc", "1.2.3", "12-3", "1,2,3.4.5"]) expect(sanitizeAmount(bad, "IDR"), bad).toBeNull();
    expect(sanitizeAmount(null, "IDR")).toBeNull();
    expect(sanitizeAmount(Number.NaN, "USD")).toBeNull();
  });
});

describe("sanitizePrice and sanitizeLot", () => {
  it("never mistakes a price's decimals for thousands", () => {
    expect(sanitizePrice("2650.50")).toBe(2650.5);
    expect(sanitizePrice("1.08500")).toBe(1.085);
    expect(sanitizePrice("2 650.50")).toBe(2650.5);
    expect(sanitizePrice("4029.790")).toBe(4029.79);
    expect(sanitizePrice(160.1)).toBe(160.1);
  });

  it("returns small decimal lots and repairs a lost dot", () => {
    expect(sanitizeLot("0.01")).toBe(0.01);
    expect(sanitizeLot("0,10")).toBe(0.1);
    expect(sanitizeLot("1.50 lot")).toBe(1.5);
    expect(sanitizeLot("001")).toBe(0.01);
    expect(sanitizeLot("010")).toBe(0.1);
    expect(sanitizeLot(0.30000000000000004)).toBe(0.3);
    expect(sanitizeLot("0")).toBeNull();
    expect(sanitizeLot("x")).toBeNull();
  });
});

describe("sanitizeTrade", () => {
  it("cleans a raw AI trade for a Rupiah account", () => {
    expect(
      sanitizeTrade(
        { symbol: "XAUUSD", volume: "0.02", open_price: "2650.50", close_price: 2645.3, profit: "-250.000", swap: "0", commission: null, stop_loss: "2 655.00" },
        "IDR",
      ),
    ).toEqual({ symbol: "XAUUSD", volume: 0.02, open_price: 2650.5, close_price: 2645.3, profit: -250000, swap: 0, commission: null, stop_loss: 2655 });
  });

  it("turns an unreadable value into null so the row is rejected, not saved wrong", () => {
    expect(sanitizeTrade({ volume: "abc", profit: "1.2.3" }, "USD")).toEqual({ volume: null, profit: null });
    expect(sanitizeTrade("not an object", "USD")).toBe("not an object");
  });
});

describe("currencyMismatch", () => {
  const rows = (profits: number[], volume = 0.02) => profits.map((profit) => ({ profit, volume }));
  it("notices Rupiah profits read as dollars, and the reverse", () => {
    expect(currencyMismatch(rows([-250000, 150000, 480000]), "USD")).toBe("looks_rupiah");
    expect(currencyMismatch(rows([-10.4, 6, 21]), "IDR")).toBe("looks_not_rupiah");
    expect(currencyMismatch(rows([-250000, 150000, 480000]), "IDR")).toBeNull();
    expect(currencyMismatch(rows([-10.4, 6, 21]), "USD")).toBeNull();
    expect(currencyMismatch(rows([-10.4]), "IDR")).toBeNull();
  });
});
