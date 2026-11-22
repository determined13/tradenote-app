import { describe, expect, it } from "vitest";
import { buildInsights, isOverlot, overlotThreshold, type InsightTrade } from "./insights";
import { labelEmotions } from "./psychology";

const opts = {
  currency: "USD" as const,
  maxTradesPerDay: null,
  riskPct: 1,
  dayOf: (iso: string) => iso.slice(0, 10),
  hourOf: (iso: string) => new Date(iso).getUTCHours(),
};

let seq = 0;
type T = {
  at: string;
  mins: number;
  pnl: number;
  lot?: number;
  symbol?: string;
  dir?: "long" | "short";
  price?: number;
  sl?: number | null;
  tags?: string[];
};
/** Trades at UTC times "YYYY-MM-DDTHH:MM". */
function make(list: T[]): InsightTrade[] {
  const trades = list.map((t) => {
    const open = new Date(`${t.at}:00Z`);
    return {
      id: String(++seq),
      symbol: t.symbol ?? "XAUUSD",
      direction: t.dir ?? "long",
      quantity: t.lot ?? 0.1,
      pnl: t.pnl,
      entry_price: t.price ?? 2000,
      stop_loss: t.sl === undefined ? 1990 : t.sl,
      tags: t.tags ?? (t.sl === null ? ["sl-none"] : []),
      opened_at: open.toISOString(),
      closed_at: new Date(open.getTime() + t.mins * 60_000).toISOString(),
    };
  });
  return labelEmotions(trades) as InsightTrade[];
}

/** Calm, spread-out trades on separate days so they do not trigger patterns. */
function calm(n: number, pnl: (i: number) => number, symbol = "EURUSD") {
  return Array.from({ length: n }, (_, i) => ({
    at: `2026-03-${String((i % 28) + 1).padStart(2, "0")}T${String(8 + (i % 3) * 4).padStart(2, "0")}:00`,
    mins: 30,
    pnl: pnl(i),
    symbol,
  }));
}

describe("buildInsights", () => {
  it("does not claim averaging down against a position that already closed", () => {
    const history = make([
      ...calm(10, () => 1),
      { at: "2026-04-01T09:00", mins: 60, pnl: 1, price: 2000 },
      { at: "2026-04-01T09:10", mins: 5, pnl: 1, price: 2100 },
      { at: "2026-04-01T09:20", mins: 10, pnl: -10, price: 2050 },
    ]);
    const layering = buildInsights(history, opts).find((insight) => insight.id === "layering")!;
    expect(layering.finding).toContain("menumpuk");
    expect(layering.finding).not.toContain("averaging down");
  });
  it("needs at least 10 closed trades", () => {
    expect(buildInsights(make(calm(5, () => 5)), opts)).toEqual([]);
  });

  it("calls out revenge trading with the gap and lot increase", () => {
    const revengeDays = Array.from({ length: 4 }, (_, d) => [
      { at: `2026-02-0${d + 1}T10:00`, mins: 10, pnl: -20, lot: 0.1 },
      { at: `2026-02-0${d + 1}T10:16`, mins: 10, pnl: -30, lot: 0.3, symbol: "GBPUSD" },
    ]).flat();
    const insights = buildInsights(make([...calm(12, (i) => (i % 2 ? 10 : -6)), ...revengeDays]), opts);
    const revenge = insights.find((i) => i.id === "revenge")!;
    expect(revenge.tone).toBe("danger");
    expect(revenge.finding).toContain("4 trade dibuka rata-rata 6 menit setelah trade rugi, dengan lot 3.0× lebih besar");
    expect(revenge.finding).toContain("-$120.00");
    expect(revenge.advice).toContain("tunggu minimal 30 menit");
  });

  it("spots averaging down, stacked positions and lot ladders", () => {
    // Buys stacked while price falls, each with a bigger lot.
    const ladder = [0.1, 0.11, 0.12, 0.13].map((l, i) => ({
      at: `2026-04-01T09:0${i}`,
      mins: 120,
      pnl: -25,
      lot: l,
      price: 2000 - i * 5,
    }));
    const insights = buildInsights(make([...calm(12, (i) => (i % 2 ? 8 : -4)), ...ladder]), opts);
    const layering = insights.find((i) => i.id === "layering")!;
    expect(layering.finding).toContain("3 di antaranya menambah posisi saat harga sedang melawan (averaging down)");
    expect(layering.finding).toContain("Paling banyak 4 posisi XAUUSD terbuka bersamaan");
    const martingale = insights.find((i) => i.id === "martingale")!;
    expect(martingale.finding).toContain("0.1 → 0.13 dalam 4 entry XAUUSD");
  });

  it("flags poor risk/reward with the break-even win rate", () => {
    const insights = buildInsights(make(calm(20, (i) => (i % 5 < 3 ? 8 : -15))), opts);
    const rr = insights.find((i) => i.id === "risk-reward")!;
    // avg win 8, avg loss 15 → needs 15 / 23 = 65% to break even; has 60%.
    expect(rr.finding).toContain("rasio 0.53 : 1");
    expect(rr.finding).toContain("minimal 65%");
    expect(rr.finding).toContain("sekarang 60%");
    expect(rr.tone).toBe("danger");
  });

  it("flags overtrading days against the daily limit", () => {
    const busyDay = (day: string) =>
      Array.from({ length: 6 }, (_, i) => ({ at: `2026-05-${day}T${String(8 + i * 2).padStart(2, "0")}:00`, mins: 20, pnl: -5, symbol: `SYM${i}` }));
    const insights = buildInsights(make([...calm(12, () => 6), ...busyDay("10"), ...busyDay("11")]), { ...opts, maxTradesPerDay: 3 });
    expect(insights.find((i) => i.id === "overtrading")!.finding).toContain("Di 2 hari dengan lebih dari 3 trade, hasilnya -$60.00");
  });

  it("suggests a normal-day limit when none is set", () => {
    const busyDay = (day: string) =>
      Array.from({ length: 12 }, (_, i) => ({ at: `2026-05-${day}T${String(i * 2).padStart(2, "0")}:00`, mins: 20, pnl: -5, symbol: `S${i}` }));
    const insights = buildInsights(make([...calm(20, () => 6), ...busyDay("10"), ...busyDay("11")]), opts);
    expect(insights.find((i) => i.id === "overtrading")!.advice).toContain("maksimal 5 trade per hari (jumlah di hari normalmu)");
  });

  it("skips the symbol advice when that symbol is most of the trading", () => {
    const main = calm(30, (i) => (i % 2 ? 4 : -9), "XAUUSD");
    const side = calm(10, () => 3, "EURUSD");
    expect(buildInsights(make([...main, ...side]), opts).some((i) => i.id === "symbols")).toBe(false);
  });

  it("praises a clean history and sorts the rest by money lost", () => {
    expect(buildInsights(make(calm(15, () => 5)), opts)).toEqual([expect.objectContaining({ id: "good", tone: "good" })]);
    const mixed = buildInsights(
      make([
        ...calm(14, (i) => (i % 2 ? 9 : -3)),
        { at: "2026-06-01T10:00", mins: 10, pnl: -50, lot: 0.1 },
        { at: "2026-06-01T10:12", mins: 10, pnl: -80, lot: 0.3 },
      ]),
      opts,
    );
    const impacts = mixed.map((i) => i.impact);
    expect(impacts).toEqual([...impacts].sort((a, b) => b - a));
  });
});

describe("new rules from the report reviews", () => {
  it("counts margin stop-outs", () => {
    const stopOuts = [1, 2, 3].map((d) => ({ at: `2026-07-0${d}T22:00`, mins: 5, pnl: -100, tags: ["stop-out"], symbol: "GBPUSD" }));
    const insight = buildInsights(make([...calm(12, () => 5), ...stopOuts]), opts).find((i) => i.id === "stop-out")!;
    expect(insight.finding).toBe("3 posisi ditutup paksa karena margin tidak cukup, di 3 hari berbeda. Hasilnya -$300.00.");
    expect(insight.rule).toContain("total lot");
  });

  it("warns when most positions have no stop loss", () => {
    const naked = calm(12, (i) => (i % 2 ? 5 : -12)).map((t) => ({ ...t, sl: null }));
    const insight = buildInsights(make([...naked, ...calm(3, () => 5, "GBPUSD")]), opts).find((i) => i.id === "no-sl")!;
    expect(insight.finding).toContain("80% posisi (12) tidak punya stop loss");
    expect(insight.tone).toBe("danger");
  });

  it("flags hedging and never says WIB for broker times", () => {
    const hedgePairs = Array.from({ length: 6 }, (_, i) => [
      { at: `2026-08-0${i + 1}T09:00`, mins: 60, pnl: 20, dir: "long" as const },
      { at: `2026-08-0${i + 1}T09:01`, mins: 60, pnl: -30, dir: "short" as const },
    ]).flat();
    const insights = buildInsights(make([...calm(12, () => 4), ...hedgePairs]), opts);
    expect(insights.find((i) => i.id === "hedge")!.finding).toContain("12 posisi dibuka atau ditahan saat ada posisi berlawanan");
    expect(insights.every((i) => !i.finding.includes("WIB"))).toBe(true);
    expect(insights.every((i) => i.id === "good" || i.rule.length > 0)).toBe(true);
  });
});

describe("overlotThreshold", () => {
  it("is twice the usual lot once there is enough history", () => {
    expect(overlotThreshold(Array.from({ length: 12 }, (_, i) => ({ quantity: i < 9 ? 0.1 : 0.5 })))).toEqual({ lots: 0.2 });
    expect(overlotThreshold([{ quantity: 1 }])).toBeNull();
  });

  it("keeps lots and shares apart, so 100 shares are not overlot next to 0.01 lot", () => {
    const forex = Array.from({ length: 10 }, () => ({ quantity: 0.01, market: "forex" }));
    const stocks = Array.from({ length: 10 }, () => ({ quantity: 100, market: "stocks" }));
    const rule = overlotThreshold([...forex, ...stocks]);
    expect(rule).toEqual({ lots: 0.02, shares: 200 });
    expect(isOverlot(rule, { quantity: 100, market: "stocks" })).toBe(false);
    expect(isOverlot(rule, { quantity: 300, market: "stocks" })).toBe(true);
    expect(isOverlot(rule, { quantity: 0.05, market: "forex" })).toBe(true);
    expect(isOverlot(rule, { quantity: 0.05, market: "bonds" })).toBe(true);
    expect(isOverlot(overlotThreshold(stocks), { quantity: 5, market: "forex" })).toBe(false);
  });
});
