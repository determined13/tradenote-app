import { describe, expect, it } from "vitest";
import { calendarMonth } from "./calendar";
import { labelEmotions } from "./psychology";
import type { ReviewTrade } from "./review";

const dayOf = (iso: string) => iso.slice(0, 10);
let n = 0;
const trade = (open: string, close: string, pnl: number, over: Partial<ReviewTrade> = {}) => ({
  id: String(++n),
  symbol: "XAUUSD",
  direction: "long" as const,
  quantity: 0.01,
  pnl,
  opened_at: `${open}:00+07:00`,
  closed_at: `${close}:00+07:00`,
  entry_price: 2000,
  tags: [] as string[],
  ...over,
});

describe("calendarMonth", () => {
  it("sums each day of the month and keeps the day's trades in time order", () => {
    const days = calendarMonth(
      labelEmotions([
        trade("2026-10-22T10:00", "2026-10-22T10:20", 30),
        trade("2026-10-22T09:00", "2026-10-22T09:10", -12.5, { tags: ["stop-out"] }),
        trade("2026-10-22T11:00", "2026-10-22T11:05", 0),
        trade("2026-09-30T09:00", "2026-09-30T09:30", 99), // another month
      ]) as ReviewTrade[],
      "2026-10",
      dayOf,
    );
    expect(Object.keys(days)).toEqual(["2026-10-22"]);
    expect(days["2026-10-22"]).toMatchObject({ pnl: 17.5, trades: 3, wins: 1, losses: 1, stopOuts: 1 });
    expect(days["2026-10-22"].shown.map((t) => t.pnl)).toEqual([-12.5, 30, 0]);
    expect(days["2026-10-22"].shown[0]).toMatchObject({ stopOut: true, emotion: "TENANG" });
  });

  it("shows only the largest results on a busy day", () => {
    const busy = Array.from({ length: 25 }, (_, i) =>
      trade(`2026-10-23T${String(8 + Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`, "2026-10-23T20:00", i % 2 ? i : -i),
    );
    const day = calendarMonth(labelEmotions(busy) as ReviewTrade[], "2026-10", dayOf, 5)["2026-10-23"];
    expect(day.trades).toBe(25);
    expect(day.shown).toHaveLength(5);
    expect(day.shown.map((t) => Math.abs(t.pnl)).sort((a, b) => b - a)).toEqual([24, 23, 22, 21, 20]);
    const opens = day.shown.map((t) => t.openedAt);
    expect(opens).toEqual([...opens].sort());
  });
});
