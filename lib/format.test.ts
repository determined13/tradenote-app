import { describe, expect, it } from "vitest";
import { formatCompactSigned, formatMoney, parseAmount } from "./format";

const plain = (s: string) => s.replace(/ /g, " ");

describe("formatMoney", () => {
  it("formats each account currency", () => {
    expect(formatMoney(1234.5, "USD")).toBe("$1,234.50");
    expect(formatMoney(-12.3, "USC", { sign: true })).toBe("-12.30 USC");
    expect(formatMoney(914941.21, "IDR", { sign: true })).toBe("+Rp\u00a0914.941");
    expect(formatMoney(4984620, "IDR", { sign: true })).toBe("+Rp\u00a04.984.620");
    expect(formatMoney(-1552145.32, "IDR")).toBe("-Rp\u00a01.552.145");
  });
});

describe("formatCompactSigned", () => {
  it("shortens Rupiah for calendar cells", () => {
    expect(plain(formatCompactSigned(914941.21, "IDR"))).toBe("+914,9 rb");
    expect(plain(formatCompactSigned(-1552145, "IDR"))).toBe("-1,6 jt");
    expect(formatCompactSigned(12.3, "USD")).toBe("+12.30");
    expect(formatCompactSigned(12345, "USD")).toBe("+12.3K");
  });
});

describe("parseAmount", () => {
  it.each([
    ["2650.50", 2650.5],
    ["1 552 145.32", 1552145.32],
    ["15.000.000", 15000000],
    ["1.552.145,32", 1552145.32],
    ["1,552,145.32", 1552145.32],
    ["0,5", 0.5],
    ["Rp 15.000.000", 15000000],
    ["1000", 1000],
  ])("%s → %d", (text, value) => expect(parseAmount(text)).toBe(value));

  it("reads a single thousands dot only when asked (Rupiah fields)", () => {
    expect(parseAmount("16.300")).toBe(16.3);
    expect(parseAmount("16.300", { thousandsDot: true })).toBe(16300);
    expect(parseAmount("16.3", { thousandsDot: true })).toBe(16.3);
  });

  it("rejects text that is not a number", () => {
    expect(parseAmount("")).toBeNaN();
    expect(parseAmount("abc")).toBeNaN();
    expect(parseAmount("1.2.3,4,5")).toBeNaN();
  });
});
