import { describe, expect, it } from "vitest";
import { brokerDayAt, brokerDaySummary, brokerTimestampToInstant, isBrokerUtcOffset } from "./broker-time";

const now = Date.parse("2026-10-26T19:00:00Z"); // UTC+02 broker: 26 October, 21:00; WIB: 27 October.
const trade = (over = {}) => ({
  opened_at: "2026-10-26T20:45:00+07:00",
  closed_at: "2026-10-26T20:55:00+07:00",
  status: "closed",
  pnl: -20,
  quantity: 0.01,
  ...over,
});

describe("broker clock", () => {
  it("preserves the broker calendar while correcting elapsed time at a WIB day boundary", () => {
    const instant = brokerTimestampToInstant(trade().closed_at, 120)!;
    expect((now - instant) / 60_000).toBe(5);
    expect(brokerDayAt(now, 120)).toBe("2026-10-26");
    expect(brokerDaySummary([trade()], 120, now)).toEqual({
      known: true, day: "2026-10-26", todayPnl: -20, todayTrades: 1,
      lastClosed: { pnl: -20, quantity: 0.01, closedAtMs: instant },
    });
  });

  it("separates daily entries from overnight closes and ignores cancelled orders", () => {
    const summary = brokerDaySummary([
      trade({ opened_at: "2026-10-25T20:45:00+07:00" }),
      trade({ status: "open", closed_at: null, pnl: null }),
      trade({ status: "cancelled", closed_at: null, pnl: null }),
    ], 120, now);
    expect(summary).toMatchObject({ todayPnl: -20, todayTrades: 1 });
  });

  it("keeps unknown or invalid offsets unknown instead of assuming WIB or reporting zero", () => {
    for (const offset of [null, undefined, 121, 900, NaN]) {
      expect(brokerDaySummary([trade()], offset, now)).toEqual({ known: false, day: null, todayPnl: null, todayTrades: null, lastClosed: null });
    }
    expect(brokerTimestampToInstant(trade().closed_at, null)).toBeNull();
    expect(brokerTimestampToInstant("invalid", 120)).toBeNull();
  });

  it("supports western and quarter-hour broker offsets within the allowed range", () => {
    expect(brokerDayAt(Date.parse("2026-10-27T01:00Z"), -300)).toBe("2026-10-26");
    expect(brokerDayAt(Date.parse("2026-10-26T20:00Z"), 345)).toBe("2026-10-27");
    expect([-720, 0, 345, 840].every(isBrokerUtcOffset)).toBe(true);
  });
});
