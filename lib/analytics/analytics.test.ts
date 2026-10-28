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

  it("compares a stacked entry with a position still open, not a more recent closed one", () => {
    const positions = [
      { ...trade("09:00", 60, 1), entry_price: 2000 },
      { ...trade("09:10", 5, 1), entry_price: 2100 },
      { ...trade("09:20", 10, -10), entry_price: 2050 },
    ];
    const current = labelEmotions(positions)[2];
    expect(current.emotionMeta).toMatchObject({ stacked: true, previousEntryPrice: 2000 });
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

describe("labelEmotions at scale", () => {
  // The original, simple version: compares each trade with every earlier one.
  function reference(trades: PsychTrade[]) {
    const t = (iso: string) => Date.parse(iso);
    const sorted = [...trades].sort((a, b) => t(a.opened_at) - t(b.opened_at));
    return sorted.map((trade, index) => {
      const openedAt = t(trade.opened_at);
      const earlier = sorted.slice(0, index);
      const lastClosed = earlier
        .filter((x) => x.closed_at && t(x.closed_at) <= openedAt)
        .sort((a, b) => t(b.closed_at!) - t(a.closed_at!))[0];
      if (lastClosed && (lastClosed.pnl ?? 0) < 0) {
        const gap = openedAt - t(lastClosed.closed_at!);
        if (gap <= 15 * 60_000 && trade.quantity >= lastClosed.quantity * 1.5) return "REVENGE TRADING";
      }
      const sameSide = earlier.filter((x) => x.symbol === trade.symbol && x.direction === trade.direction);
      if (sameSide.some((x) => !x.closed_at || t(x.closed_at) > openedAt)) return "FOMO / LAYERING";
      const last = sameSide.at(-1);
      if (last && openedAt - t(last.opened_at) <= 5 * 60_000) return "FOMO / LAYERING";
      return "TENANG";
    });
  }

  function randomTrades(n: number, seed: number): PsychTrade[] {
    let s = seed;
    const rand = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const start = Date.UTC(2026, 0, 1);
    return Array.from({ length: n }, (_, i) => {
      const open = start + Math.floor(rand() * 60 * 24 * 60) * 60_000; // within 60 days, minute steps
      const mins = Math.floor(rand() * 90);
      return {
        id: String(i),
        symbol: ["XAUUSD", "EURUSD", "BTCUSD"][Math.floor(rand() * 3)],
        direction: rand() < 0.5 ? "long" : "short",
        quantity: [0.01, 0.02, 0.05, 0.1][Math.floor(rand() * 4)],
        pnl: Math.round((rand() - 0.55) * 1000) / 100,
        opened_at: new Date(open).toISOString(),
        closed_at: rand() < 0.03 ? null : new Date(open + mins * 60_000).toISOString(),
      } as PsychTrade;
    });
  }

  it("gives exactly the same labels as the simple version", { timeout: 30_000 }, () => {
    for (const seed of [1, 2, 3]) {
      const trades = randomTrades(800, seed);
      expect(labelEmotions(trades).map((x) => x.emotion)).toEqual(reference(trades));
    }
  });

  it("labels 20,000 trades quickly", () => {
    const trades = randomTrades(20_000, 42);
    const t0 = performance.now();
    labelEmotions(trades);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
