import { describe, expect, it } from "vitest";
import { labelEmotions, mostExpensiveEmotion, summarizeEmotions, type PsychTrade } from "./psychology";
import { computeKpis, dailyPnl, equityCurve } from "./stats";

let seq = 0;
/** A trade opened at `open` (HH:MM on 2026-10-20 WIB), lasting `mins` minutes. */
function trade(open: string, mins: number, pnl: number, quantity = 0.01, symbol = "XAUUSD", direction: "long" | "short" = "long"): PsychTrade {
  const opened = new Date(`2026-10-20T${open}:00+07:00`);
  return {
    id: String(++seq),
    symbol,
    direction,
    quantity,
    pnl,
    opened_at: opened.toISOString(),
    closed_at: new Date(opened.getTime() + mins * 60_000).toISOString(),
  };
}

describe("labelEmotions", () => {
  it("flags a bigger lot right after a loss as revenge", () => {
    const [loss, revenge] = labelEmotions([trade("09:00", 10, -20, 0.02), trade("09:14", 5, -30, 0.05, "EURUSD")]);
    expect(loss.emotion).toBe("TENANG");
    expect(revenge.emotion).toBe("REVENGE TRADING");
    expect(revenge.emotionReason).toBe("Masuk 4 menit setelah rugi, lot naik 0.02 → 0.05");
  });

  it("does not flag revenge after a win, after the window, or without a lot increase", () => {
    const labels = labelEmotions([
      trade("09:00", 10, 20, 0.02),
      trade("09:12", 5, -5, 0.05, "EURUSD"), // after a win
      trade("09:40", 5, 5, 0.1, "GBPUSD"), // 23 min after the loss
      trade("10:00", 5, -5, 0.1, "USDJPY"),
      trade("10:06", 5, 5, 0.12, "AUDUSD"), // lot only 1.2x
    ]).map((t) => t.emotion);
    expect(labels).toEqual(["TENANG", "TENANG", "TENANG", "TENANG", "TENANG"]);
  });

  it("flags stacking on an open position as layering", () => {
    const labels = labelEmotions([trade("09:00", 60, 10), trade("09:20", 30, -15), trade("09:25", 30, -15, 0.01, "XAUUSD", "short")]);
    expect(labels.map((t) => t.emotion)).toEqual(["TENANG", "FOMO / LAYERING", "TENANG"]);
  });

  it("flags quick repeat entries on the same symbol and direction as layering", () => {
    const labels = labelEmotions([trade("09:00", 1, 3), trade("09:03", 1, 2)]);
    expect(labels[1].emotion).toBe("FOMO / LAYERING");
    expect(labels[1].emotionReason).toBe("Entry XAUUSD lagi 3 menit setelah entry sebelumnya");
  });

  it("prefers revenge over layering", () => {
    const labels = labelEmotions([trade("09:00", 2, -10, 0.01), trade("09:04", 2, -10, 0.03)]);
    expect(labels[1].emotion).toBe("REVENGE TRADING");
  });

  it("sorts by open time before labelling", () => {
    const labels = labelEmotions([trade("09:14", 5, -30, 0.05, "EURUSD"), trade("09:00", 10, -20, 0.02)]);
    expect(labels.map((t) => t.emotion)).toEqual(["TENANG", "REVENGE TRADING"]);
  });
});

describe("emotion summary", () => {
  it("finds the most expensive emotion", () => {
    const labeled = labelEmotions([
      trade("09:00", 10, -20, 0.02),
      trade("09:14", 5, -30, 0.05, "EURUSD"), // revenge -30
      trade("11:00", 60, 15),
      trade("11:10", 30, -12), // layering -12
    ]);
    const summary = summarizeEmotions(labeled);
    expect(summary).toEqual([
      { emotion: "REVENGE TRADING", count: 1, netPnl: -30, winRate: 0 },
      { emotion: "FOMO / LAYERING", count: 1, netPnl: -12, winRate: 0 },
      { emotion: "TENANG", count: 2, netPnl: -5, winRate: 0.5 },
    ]);
    expect(mostExpensiveEmotion(summary)?.emotion).toBe("REVENGE TRADING");
  });

  it("returns null when no emotional pattern lost money", () => {
    expect(mostExpensiveEmotion(summarizeEmotions(labelEmotions([trade("09:00", 5, 10)])))).toBeNull();
  });
});

describe("computeKpis", () => {
  const trades = [trade("09:00", 5, 100), trade("10:00", 5, -50), trade("11:00", 5, -30), trade("12:00", 5, 80), trade("13:00", 5, 0)];

  it("computes the core numbers", () => {
    const k = computeKpis(trades);
    expect(k).toMatchObject({ trades: 5, wins: 2, losses: 2, netPnl: 100, winRate: 0.4, expectancy: 20, avgWin: 90, avgLoss: -40 });
    expect(k.profitFactor).toBeCloseTo(180 / 80);
    expect(k.maxDrawdown).toBe(80); // 100 → 20
    expect(k.maxDrawdownPct).toBeNull();
  });

  it("gives drawdown as a percentage with a starting balance", () => {
    const k = computeKpis(trades, 1000);
    expect(k.maxDrawdown).toBe(80);
    expect(k.maxDrawdownPct).toBeCloseTo(80 / 1100);
  });

  it("handles no trades and no losses", () => {
    expect(computeKpis([])).toMatchObject({ trades: 0, winRate: null, profitFactor: null, expectancy: null, maxDrawdown: 0 });
    expect(computeKpis([trade("09:00", 5, 10)]).profitFactor).toBe(Infinity);
  });

  it("ignores open trades", () => {
    expect(computeKpis([{ pnl: null, closed_at: null }, trade("09:00", 5, 10)]).trades).toBe(1);
  });
});

describe("equityCurve and dailyPnl", () => {
  it("builds a running balance", () => {
    expect(equityCurve([trade("09:00", 5, 10), trade("10:00", 5, -4)], 100).map((p) => p.equity)).toEqual([110, 106]);
  });

  it("sums results per day", () => {
    const days = dailyPnl([trade("09:00", 5, 10.1), trade("10:00", 5, -4.05)], (iso) => iso.slice(0, 10));
    expect([...days.values()]).toEqual([{ pnl: 6.05, trades: 2 }]);
  });
});
