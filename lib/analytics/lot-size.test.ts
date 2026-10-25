import { describe, expect, it } from "vitest";
import { calculateLot, INSTRUMENTS } from "./lot-size";

const get = (symbol: string) => INSTRUMENTS.find((i) => i.symbol === symbol)!;

describe("calculateLot", () => {
  it("gold: $1,000 balance, 1% risk, $5 stop → 0.02 lot", () => {
    // $10 risk ÷ ($5 × 100 oz) = 0.02
    const r = calculateLot({ instrument: get("XAUUSD"), balance: 1000, riskPct: 1, entry: 2650, stopLoss: 2645 });
    expect(r).toMatchObject({ ok: true, lot: 0.02, riskAmount: 10, actualRisk: 10, lossPerLot: 500, stopPips: 50 });
  });

  it("EURUSD: $5,000, 2% risk, 25 pip stop → 0.4 lot", () => {
    // $100 ÷ (0.0025 × 100,000) = 0.4
    const r = calculateLot({ instrument: get("EURUSD"), balance: 5000, riskPct: 2, entry: 1.085, stopLoss: 1.0825 });
    expect(r).toMatchObject({ ok: true, lot: 0.4, stopPips: 25, lossPerLot: 250 });
  });

  it("USDJPY converts the yen loss to dollars", () => {
    // 50 pip stop at 150.00: 0.5 × 100,000 ÷ 150 = $333.33 per lot; $100 risk → 0.3 lot
    const r = calculateLot({ instrument: get("USDJPY"), balance: 10_000, riskPct: 1, entry: 150, stopLoss: 149.5 });
    expect(r).toMatchObject({ ok: true, lot: 0.3, lossPerLot: 333.33, stopPips: 50 });
  });

  it("cross pairs need the USD rate of the quote currency", () => {
    const missing = calculateLot({ instrument: get("GBPJPY"), balance: 1000, riskPct: 1, entry: 195, stopLoss: 194 });
    expect(missing).toEqual({ ok: false, error: "Isi kurs USD/JPY untuk pair ini." });
    const r = calculateLot({ instrument: get("GBPJPY"), balance: 1000, riskPct: 1, entry: 195, stopLoss: 194, usdToQuote: 150 });
    // 1.00 × 100,000 ÷ 150 = $666.67 per lot; $10 risk → 0.01 lot (rounded down from 0.015)
    expect(r).toMatchObject({ ok: true, lot: 0.01, aboveRisk: false });
  });

  it("rounds down and warns when the minimum lot is above the risk", () => {
    const r = calculateLot({ instrument: get("XAUUSD"), balance: 100, riskPct: 1, entry: 2650, stopLoss: 2640 });
    // $1 ÷ $1,000 per lot = 0.001 → minimum 0.01 lot, which risks $10
    expect(r).toMatchObject({ ok: true, lot: 0.01, actualRisk: 10, aboveRisk: true });
  });

  it("works for short trades (stop above entry)", () => {
    const r = calculateLot({ instrument: get("XAUUSD"), balance: 1000, riskPct: 1, entry: 2645, stopLoss: 2650 });
    expect(r).toMatchObject({ ok: true, lot: 0.02 });
  });

  it("IDR account: converts the dollar loss with the USD/IDR rate", () => {
    // Rp 16,300,000 balance, 1% = Rp 163,000 risk. $5 gold stop = $500 per lot = Rp 8,150,000 per lot → 0.02 lot
    const r = calculateLot({
      instrument: get("XAUUSD"),
      balance: 16_300_000,
      riskPct: 1,
      entry: 2650,
      stopLoss: 2645,
      accountPerUsd: 16_300,
    });
    expect(r).toMatchObject({ ok: true, lot: 0.02, riskAmount: 163_000, lossPerLot: 8_150_000, actualRisk: 163_000 });
    expect(calculateLot({ instrument: get("XAUUSD"), balance: 1, riskPct: 1, entry: 2, stopLoss: 1, accountPerUsd: 0 })).toEqual({
      ok: false,
      error: "Isi kurs USD ke mata uang akun.",
    });
  });

  it("rejects bad input", () => {
    expect(calculateLot({ instrument: get("XAUUSD"), balance: 0, riskPct: 1, entry: 1, stopLoss: 2 }).ok).toBe(false);
    expect(calculateLot({ instrument: get("XAUUSD"), balance: 100, riskPct: 1, entry: 2, stopLoss: 2 }).ok).toBe(false);
  });
});
