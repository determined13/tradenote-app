import { describe, expect, it } from "vitest";
import { INSTRUMENTS } from "./lot-size";
import { checkPlan, type PlanInput } from "./plan-check";
import { labelEmotions } from "./psychology";
import {
  afterBigDays,
  findHedges,
  lastDayLesson,
  monthlyBreakdown,
  notableTrades,
  stopLossCoverage,
  weeklyAdherence,
  type ReviewTrade,
} from "./review";

const dayOf = (iso: string) => iso.slice(0, 10);
let seq = 0;
type T = { at: string; mins: number; pnl: number; dir?: "long" | "short"; lot?: number; sl?: number | null; tags?: string[]; symbol?: string };
function make(list: T[]): ReviewTrade[] {
  return labelEmotions(
    list.map((t) => {
      const open = new Date(`${t.at}:00Z`);
      return {
        id: String(++seq),
        symbol: t.symbol ?? "XAUUSD",
        direction: t.dir ?? "long",
        quantity: t.lot ?? 0.05,
        pnl: t.pnl,
        entry_price: 2000,
        stop_loss: t.sl === undefined ? 1990 : t.sl,
        tags: t.tags ?? (t.sl === null ? ["sl-none"] : []),
        opened_at: open.toISOString(),
        closed_at: new Date(open.getTime() + t.mins * 60_000).toISOString(),
      };
    }),
  ) as ReviewTrade[];
}

describe("findHedges and notableTrades", () => {
  // Like the 4 February trades: a sell and a buy opened 19 seconds apart.
  const trades = make([
    { at: "2026-02-04T12:10", mins: 990, pnl: 1005.25, dir: "short", sl: null },
    { at: "2026-02-04T12:09", mins: 990, pnl: -1020.65, dir: "long", sl: null },
    { at: "2026-04-07T21:16", mins: 41, pnl: 233.7, dir: "short" },
    { at: "2026-05-01T10:00", mins: 30, pnl: -300, tags: ["stop-out"], sl: null },
  ]);

  it("pairs opposite positions open at the same time", () => {
    const hedges = findHedges(trades);
    expect(hedges.get(trades.find((t) => t.pnl === 1005.25)!.id)).toHaveLength(1);
    expect(hedges.has(trades.find((t) => t.pnl === 233.7)!.id)).toBe(false);
  });

  it("explains that the biggest profit was half of a losing hedge", () => {
    const { best, worst } = notableTrades(trades, null);
    expect(best[0]).toMatchObject({ notes: expect.arrayContaining(["Hedge", "Tanpa SL"]), pairPnl: -15.4 });
    expect(best[0].lesson).toContain("hasil gabungannya -15.4");
    expect(best[1].lesson).toContain("layak diulang");
    expect(worst[0].trade.pnl).toBe(-1020.65);
    expect(worst[1]).toMatchObject({ notes: expect.arrayContaining(["Stop-out"]) });
    expect(worst[1].lesson).toContain("margin");
  });
});

describe("monthly, weekly, after big days, stop loss coverage", () => {
  const trades = make([
    { at: "2026-03-02T09:00", mins: 10, pnl: 50 },
    { at: "2026-03-03T09:00", mins: 10, pnl: -20, tags: ["stop-out"] },
    { at: "2026-04-06T09:00", mins: 10, pnl: 30, sl: null },
    { at: "2026-04-06T09:20", mins: 10, pnl: -10, sl: null },
  ]);

  it("breaks results down by month, newest first", () => {
    expect(monthlyBreakdown(trades, dayOf)).toEqual([
      { month: "2026-04", trades: 2, net: 20, winRate: 0.5, profitFactor: 3, stopOuts: 0 },
      { month: "2026-03", trades: 2, net: 30, winRate: 0.5, profitFactor: 2.5, stopOuts: 1 },
    ]);
  });

  it("compares disciplined weeks with the others", () => {
    const w = weeklyAdherence(trades, null, dayOf);
    expect(w.rows.map((r) => [r.week, r.breaks])).toEqual([
      ["2026-04-06", 0],
      ["2026-03-02", 1],
    ]);
    expect(w).toMatchObject({ disciplinedAvg: 20, othersAvg: 30 });
  });

  it("measures stop loss coverage", () => {
    expect(stopLossCoverage(trades)).toEqual({ share: 0.5, without: 2, withoutNet: 20, withNet: 30, unknown: 0 });
  });

  it("does not count unknown stop losses as missing (audit #11)", () => {
    const mixed = make([
      { at: "2026-03-02T09:00", mins: 10, pnl: 50, sl: null, tags: ["sl-unknown"] },
      { at: "2026-03-03T09:00", mins: 10, pnl: -20, sl: null },
      { at: "2026-03-04T09:00", mins: 10, pnl: 15 },
    ]);
    expect(stopLossCoverage(mixed)).toEqual({ share: 0.5, without: 1, withoutNet: -20, withNet: 15, unknown: 1 });
    expect(notableTrades(mixed, null).best[0].notes).toContain("SL tidak tercatat");
  });

  it("keeps legacy empty SL fields unknown and does not infer SL compliance from a loss", () => {
    const legacy = make([{ at: "2026-03-02T09:00", mins: 10, pnl: -20, sl: null, tags: [] }]);
    expect(stopLossCoverage(legacy)).toMatchObject({ unknown: 1, without: 0 });
    const worst = notableTrades(legacy, null).worst[0];
    expect(worst.notes).toContain("SL tidak tercatat");
    expect(worst.lesson).toContain("belum bisa dinilai");
    expect(worst.lesson).not.toContain("sesuai SL");
    expect(lastDayLesson(legacy, null, dayOf)!.lesson).toContain("belum bisa dinilai sepenuhnya");
  });

  it("uses explicit zero and an SL close reason as evidence without inventing a price", () => {
    const explicit = make([
      { at: "2026-03-02T09:00", mins: 10, pnl: -20, sl: null, tags: ["sl-none"] },
      { at: "2026-03-03T09:00", mins: 10, pnl: -15, sl: null, tags: ["sl", "sl-unknown"] },
    ]);
    expect(stopLossCoverage(explicit)).toMatchObject({ unknown: 0, without: 1, withoutNet: -20, withNet: -15 });
    expect(notableTrades(explicit, null).worst[1].notes).not.toContain("Tanpa SL");
  });

  it("finds the day after a big profit day", () => {
    const days = Array.from({ length: 15 }, (_, i) => {
      const day = `2026-06-${String(i + 1).padStart(2, "0")}`;
      // Every third day is a big win, and the day after it loses.
      const pnl = i % 3 === 0 ? 100 : i % 3 === 1 ? -60 : 5;
      return { at: `${day}T09:00`, mins: 10, pnl };
    });
    expect(afterBigDays(make(days), dayOf)).toMatchObject({ bigDays: 5, nextDayAvg: -60 });
  });
});

describe("lastDayLesson", () => {
  it("still addresses rules broken on a profitable day (audit #10)", () => {
    const lesson = lastDayLesson(make([{ at: "2026-07-03T09:00", mins: 10, pnl: 40, sl: null }]), null, dayOf)!;
    expect(lesson.breaks).toEqual([{ label: "Tanpa SL", count: 1, pnl: 40 }]);
    expect(lesson.lesson).toContain("Profit tidak membuktikan disiplin");
    expect(lesson.lesson).not.toContain("Hari yang disiplin");
  });

  it("picks the costliest rule break of the last day", () => {
    const lesson = lastDayLesson(
      make([
        { at: "2026-07-01T09:00", mins: 10, pnl: 20 },
        { at: "2026-07-02T09:00", mins: 10, pnl: -30 },
        { at: "2026-07-02T09:15", mins: 10, pnl: -80, lot: 0.2, symbol: "EURUSD" }, // revenge
      ]),
      null,
      dayOf,
    )!;
    expect(lesson).toMatchObject({ day: "2026-07-02", trades: 2, net: -110 });
    expect(lesson.breaks).toEqual([{ label: "Revenge trading", count: 1, pnl: -80 }]);
    expect(lesson.lesson).toContain("jeda 30 menit");
  });
});

describe("checkPlan", () => {
  const gold = INSTRUMENTS.find((i) => i.symbol === "XAUUSD")!;
  const base: PlanInput = {
    instrument: gold,
    direction: "long",
    entry: 2650,
    stopLoss: 2645,
    lot: 0.02,
    balance: 1000,
    riskPct: 1,
    maxDailyLoss: 30,
    maxTradesPerDay: 5,
    todayPnl: 0,
    todayTrades: 1,
    lastClosed: null,
    lastSameSideEntryMs: null,
    overlotThreshold: 0.1,
    nowMs: Date.UTC(2026, 9, 26, 10, 0),
  };
  const money = (v: number) => `$${v.toFixed(2)}`;

  it("passes a plan that fits every rule", () => {
    const r = checkPlan(base, money);
    expect(r.verdict).toBe("ok");
    expect(r.risk).toBe(10);
    expect(r.perspectives[0].points[0]).toBe("Kalau kena SL: rugi $10.00 (1.00% saldo). Aturanmu 1%.");
  });

  it("stops a plan without a stop loss, or with the stop on the wrong side", () => {
    expect(checkPlan({ ...base, stopLoss: null }, money).verdict).toBe("stop");
    expect(checkPlan({ ...base, stopLoss: 2655 }, money).perspectives[0].points[0]).toContain("di bawah harga entry");
  });

  it("flags too much risk and gives the lot that fits", () => {
    const r = checkPlan({ ...base, lot: 0.05 }, money);
    expect(r.perspectives[0]).toMatchObject({ verdict: "stop" });
    expect(r.perspectives[0].points).toContain("Lot sesuai aturan: 0.02.");
  });

  it("never approves a plan whose risk could not be worked out (audit #1)", () => {
    const gbpjpy = INSTRUMENTS.find((i) => i.symbol === "GBPJPY")!;
    const noRate = checkPlan({ ...base, instrument: gbpjpy, entry: 195, stopLoss: 194, lot: 100 }, money);
    expect(noRate.verdict).toBe("unknown");
    expect(noRate.perspectives[0].points[0]).toBe("Belum bisa dinilai: Isi kurs USD/JPY untuk pair ini.");
    const withRate = checkPlan({ ...base, instrument: gbpjpy, entry: 195, stopLoss: 194, lot: 100, usdToQuote: 150 }, money);
    expect(withRate.verdict).toBe("stop");
    expect(withRate.risk).toBe(66667);
    expect(checkPlan({ ...base, balance: null }, money).verdict).toBe("unknown");
  });

  it("cannot approve unknown daily or recent-loss conditions; manual valid inputs restore evaluation", () => {
    const unknown = checkPlan({ ...base, todayPnl: null, todayTrades: null, recentLossKnown: false }, money);
    expect(unknown.verdict).toBe("unknown");
    expect(unknown.perspectives[1].verdict).toBe("unknown");
    expect(unknown.perspectives[2].verdict).toBe("unknown");
    expect(checkPlan({ ...base, todayPnl: NaN, todayTrades: -1 }, money).verdict).toBe("unknown");
    expect(checkPlan({ ...base, todayTrades: 1.5 }, money).verdict).toBe("unknown");
    expect(checkPlan({ ...base, recentLossKnown: true }, money).verdict).toBe("ok");
    expect(checkPlan({ ...base, todayPnl: -30, todayTrades: null, recentLossKnown: false }, money).verdict).toBe("stop");
  });

  it("stops when the daily limits are used up", () => {
    expect(checkPlan({ ...base, todayPnl: -30 }, money).perspectives[1].verdict).toBe("stop");
    expect(checkPlan({ ...base, todayTrades: 5 }, money).perspectives[1].verdict).toBe("stop");
    expect(checkPlan({ ...base, todayPnl: -25 }, money).perspectives[1]).toMatchObject({ verdict: "warn" });
  });

  it("warns about revenge, stacking and overlot", () => {
    const revenge = checkPlan({ ...base, lot: 0.03, lastClosed: { pnl: -12, closedAtMs: base.nowMs - 8 * 60_000, quantity: 0.02 } }, money);
    expect(revenge.perspectives[2]).toMatchObject({ verdict: "stop" });
    expect(revenge.perspectives[2].points[0]).toContain("Baru 8 menit sejak trade rugi, dan lot naik 0.02 → 0.03");
    expect(checkPlan({ ...base, lastSameSideEntryMs: base.nowMs - 2 * 60_000 }, money).perspectives[2].verdict).toBe("warn");
    expect(checkPlan({ ...base, lot: 0.1, balance: 100_000 }, money).perspectives[2].points[0]).toContain("2× lot biasamu");
  });
});
