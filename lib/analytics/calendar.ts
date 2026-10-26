// Per-day detail for the P&L calendar: totals, rule breaks and the day's trades.
// Pure function; the dashboard builds it on the server for the month shown.

import type { EmotionLabel } from "./psychology";
import { isStopOut, type ReviewTrade } from "./review";

export type CalendarTrade = {
  id: string;
  openedAt: string;
  closedAt: string;
  symbol: string;
  direction: "long" | "short";
  quantity: number;
  pnl: number;
  emotion: EmotionLabel;
  stopOut: boolean;
};

export type CalendarDay = {
  pnl: number;
  trades: number;
  wins: number;
  losses: number;
  revenge: number;
  layering: number;
  stopOuts: number;
  /** All trades on a quiet day; otherwise the largest results, in time order. */
  shown: CalendarTrade[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Days of `month` ("YYYY-MM") keyed "YYYY-MM-DD" by close day. */
export function calendarMonth(
  trades: ReviewTrade[],
  month: string,
  dayOf: (iso: string) => string,
  limit = 10,
): Record<string, CalendarDay> {
  const byDay = new Map<string, ReviewTrade[]>();
  for (const t of trades) {
    if (t.pnl == null || !t.closed_at) continue;
    const key = dayOf(t.closed_at);
    if (!key.startsWith(month)) continue;
    const list = byDay.get(key);
    if (list) list.push(t);
    else byDay.set(key, [t]);
  }

  const days: Record<string, CalendarDay> = {};
  for (const [key, list] of byDay) {
    const biggest = list.length <= limit ? list : [...list].sort((a, b) => Math.abs(b.pnl!) - Math.abs(a.pnl!)).slice(0, limit);
    days[key] = {
      pnl: round2(list.reduce((s, t) => s + t.pnl!, 0)),
      trades: list.length,
      wins: list.filter((t) => t.pnl! > 0).length,
      losses: list.filter((t) => t.pnl! < 0).length,
      revenge: list.filter((t) => t.emotion === "REVENGE TRADING").length,
      layering: list.filter((t) => t.emotion === "FOMO / LAYERING").length,
      stopOuts: list.filter(isStopOut).length,
      shown: [...biggest]
        .sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at))
        .map((t) => ({
          id: t.id,
          openedAt: t.opened_at,
          closedAt: t.closed_at!,
          symbol: t.symbol,
          direction: t.direction,
          quantity: t.quantity,
          pnl: t.pnl!,
          emotion: t.emotion,
          stopOut: isStopOut(t),
        })),
    };
  }
  return days;
}
