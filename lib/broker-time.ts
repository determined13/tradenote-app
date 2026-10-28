// Imports preserve the broker's wall clock as a pseudo timestamp in UTC+07.
// Keep that historical display intact; only current-time checks use real instants.
const MINUTE = 60_000;
const STORAGE_OFFSET_MINUTES = 420;

export function isBrokerUtcOffset(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= -720 && value <= 840 && value % 15 === 0;
}

/** The calendar day on the configured broker clock, or unknown without a clock. */
export function brokerDayAt(nowMs: number, offset: number | null | undefined): string | null {
  if (!isBrokerUtcOffset(offset) || !Number.isFinite(nowMs)) return null;
  return new Date(nowMs + offset * MINUTE).toISOString().slice(0, 10);
}

/** Convert a legacy pseudo timestamp into an actual UTC instant. */
export function brokerTimestampToInstant(iso: string, offset: number | null | undefined): number | null {
  const timestamp = Date.parse(iso);
  return isBrokerUtcOffset(offset) && Number.isFinite(timestamp)
    ? timestamp + (STORAGE_OFFSET_MINUTES - offset) * MINUTE
    : null;
}

type ClockTrade = {
  opened_at: string;
  closed_at: string | null;
  status: string;
  pnl: number | null;
  quantity: number;
};

/** Day counts and the latest real close time for the current broker session. */
export function brokerDaySummary(trades: ClockTrade[], offset: number | null | undefined, nowMs: number) {
  const day = brokerDayAt(nowMs, offset);
  if (day == null) return { known: false, day: null, todayPnl: null, todayTrades: null, lastClosed: null };
  let todayTrades = 0;
  let pnl = 0;
  let lastClosed: { pnl: number; closedAtMs: number; quantity: number } | null = null;
  for (const trade of trades) {
    const openedAt = brokerTimestampToInstant(trade.opened_at, offset);
    if (trade.status !== "cancelled" && openedAt != null && brokerDayAt(openedAt, offset) === day) todayTrades++;
    if (trade.status !== "closed" || !trade.closed_at || trade.pnl == null) continue;
    const closedAtMs = brokerTimestampToInstant(trade.closed_at, offset);
    if (closedAtMs == null || closedAtMs > nowMs) continue;
    if (brokerDayAt(closedAtMs, offset) === day) pnl += trade.pnl;
    if (!lastClosed || closedAtMs > lastClosed.closedAtMs) lastClosed = { pnl: trade.pnl, closedAtMs, quantity: trade.quantity };
  }
  return { known: true, day, todayPnl: Math.round(pnl * 100) / 100, todayTrades, lastClosed };
}
