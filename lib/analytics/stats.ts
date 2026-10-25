// Performance numbers for the dashboard. Pure functions over closed trades.

export type StatTrade = {
  pnl: number | null;
  closed_at: string | null;
};

export type Kpis = {
  trades: number;
  wins: number;
  losses: number;
  netPnl: number;
  /** Share of trades with a profit (0–1), or null with no trades. */
  winRate: number | null;
  /** Gross profit ÷ gross loss. Infinity when there are no losses. */
  profitFactor: number | null;
  /** Average result per trade. */
  expectancy: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  /** Largest drop from a peak in equity, as a positive amount. */
  maxDrawdown: number;
  /** maxDrawdown as a share of the peak, when a starting balance is known. */
  maxDrawdownPct: number | null;
};

export type EquityPoint = { time: string; equity: number; pnl: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Closed trades with a result, oldest first. */
export function closedTrades<T extends StatTrade>(trades: T[]): (T & { pnl: number; closed_at: string })[] {
  return trades
    .filter((t): t is T & { pnl: number; closed_at: string } => t.pnl != null && t.closed_at != null)
    .sort((a, b) => Date.parse(a.closed_at) - Date.parse(b.closed_at));
}

export function equityCurve(trades: StatTrade[], startingBalance = 0): EquityPoint[] {
  let equity = startingBalance;
  return closedTrades(trades).map((t) => {
    equity += t.pnl;
    return { time: t.closed_at, equity: round2(equity), pnl: t.pnl };
  });
}

export function computeKpis(trades: StatTrade[], startingBalance: number | null = null): Kpis {
  const closed = closedTrades(trades);
  const wins = closed.filter((t) => t.pnl > 0);
  const losses = closed.filter((t) => t.pnl < 0);
  const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
  const netPnl = round2(grossProfit - grossLoss);

  // Drawdown: walk the equity curve, tracking the highest point so far.
  const start = startingBalance ?? 0;
  let peak = start;
  let maxDrawdown = 0;
  let maxDrawdownPct: number | null = null;
  for (const point of equityCurve(closed, start)) {
    peak = Math.max(peak, point.equity);
    const drop = peak - point.equity;
    if (drop > maxDrawdown) {
      maxDrawdown = drop;
      maxDrawdownPct = startingBalance && peak > 0 ? drop / peak : null;
    }
  }

  const n = closed.length;
  return {
    trades: n,
    wins: wins.length,
    losses: losses.length,
    netPnl,
    winRate: n ? wins.length / n : null,
    profitFactor: n === 0 ? null : grossLoss === 0 ? (grossProfit > 0 ? Infinity : null) : grossProfit / grossLoss,
    expectancy: n ? round2(netPnl / n) : null,
    avgWin: wins.length ? round2(grossProfit / wins.length) : null,
    avgLoss: losses.length ? round2(-grossLoss / losses.length) : null,
    maxDrawdown: round2(maxDrawdown),
    maxDrawdownPct,
  };
}

/** Net result per calendar day. `dayOf` turns a timestamp into "YYYY-MM-DD". */
export function dailyPnl(trades: StatTrade[], dayOf: (iso: string) => string) {
  const days = new Map<string, { pnl: number; trades: number }>();
  for (const t of closedTrades(trades)) {
    const key = dayOf(t.closed_at);
    const day = days.get(key) ?? { pnl: 0, trades: 0 };
    day.pnl = round2(day.pnl + t.pnl);
    day.trades += 1;
    days.set(key, day);
  }
  return days;
}
