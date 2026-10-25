// Labels each trade with the emotion its timing and lot size point to.
// Based only on what the trades show, not on what the trader reports.

export type EmotionLabel = "REVENGE TRADING" | "FOMO / LAYERING" | "TENANG";

export const EMOTION_RULES = {
  /** Re-entry within this many minutes after a losing trade closed... */
  revengeWindowMinutes: 15,
  /** ...with a lot at least this many times the losing trade's lot. */
  revengeLotMultiplier: 1.5,
  /** New entry on the same symbol and direction within this many minutes of the previous one. */
  layeringWindowMinutes: 5,
} as const;

export type PsychTrade = {
  id: string;
  symbol: string;
  direction: "long" | "short";
  quantity: number;
  pnl: number | null;
  opened_at: string;
  closed_at: string | null;
};

export type LabeledTrade<T extends PsychTrade = PsychTrade> = T & {
  emotion: EmotionLabel;
  /** Why the label was given, in Indonesian. */
  emotionReason: string;
};

const MINUTE = 60_000;
const time = (iso: string) => Date.parse(iso);
const lot = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const minutes = (ms: number) => Math.max(0, Math.round(ms / MINUTE));

/**
 * Labels trades in the order they were opened. Rules, first match wins:
 * 1. REVENGE TRADING: opened soon after a loss closed, with a clearly bigger lot.
 * 2. FOMO / LAYERING: stacked on an open position, or opened right after
 *    another entry, on the same symbol and direction.
 * 3. TENANG: everything else.
 */
export function labelEmotions<T extends PsychTrade>(trades: T[]): LabeledTrade<T>[] {
  const rules = EMOTION_RULES;
  const sorted = [...trades].sort((a, b) => time(a.opened_at) - time(b.opened_at));

  return sorted.map((trade, index) => {
    const openedAt = time(trade.opened_at);
    const earlier = sorted.slice(0, index);

    // The most recent trade that had already closed when this one opened.
    const lastClosed = earlier
      .filter((t) => t.closed_at && time(t.closed_at) <= openedAt)
      .sort((a, b) => time(b.closed_at!) - time(a.closed_at!))[0];

    if (lastClosed && (lastClosed.pnl ?? 0) < 0) {
      const gap = openedAt - time(lastClosed.closed_at!);
      if (gap <= rules.revengeWindowMinutes * MINUTE && trade.quantity >= lastClosed.quantity * rules.revengeLotMultiplier) {
        return {
          ...trade,
          emotion: "REVENGE TRADING",
          emotionReason: `Masuk ${minutes(gap)} menit setelah rugi, lot naik ${lot(lastClosed.quantity)} → ${lot(trade.quantity)}`,
        };
      }
    }

    const sameSide = earlier.filter((t) => t.symbol === trade.symbol && t.direction === trade.direction);
    const stillOpen = sameSide.find((t) => !t.closed_at || time(t.closed_at) > openedAt);
    if (stillOpen) {
      return {
        ...trade,
        emotion: "FOMO / LAYERING",
        emotionReason: `Menumpuk posisi ${trade.symbol} saat posisi sebelumnya masih terbuka`,
      };
    }
    const lastEntry = sameSide.at(-1);
    if (lastEntry && openedAt - time(lastEntry.opened_at) <= rules.layeringWindowMinutes * MINUTE) {
      return {
        ...trade,
        emotion: "FOMO / LAYERING",
        emotionReason: `Entry ${trade.symbol} lagi ${minutes(openedAt - time(lastEntry.opened_at))} menit setelah entry sebelumnya`,
      };
    }

    return { ...trade, emotion: "TENANG", emotionReason: "Tidak ada pola emosi" };
  });
}

export type EmotionSummary = {
  emotion: EmotionLabel;
  count: number;
  netPnl: number;
  winRate: number | null;
};

export function summarizeEmotions(labeled: LabeledTrade[]): EmotionSummary[] {
  const order: EmotionLabel[] = ["REVENGE TRADING", "FOMO / LAYERING", "TENANG"];
  return order.map((emotion) => {
    const group = labeled.filter((t) => t.emotion === emotion && t.pnl != null);
    const wins = group.filter((t) => t.pnl! > 0).length;
    return {
      emotion,
      count: group.length,
      netPnl: Math.round(group.reduce((sum, t) => sum + t.pnl!, 0) * 100) / 100,
      winRate: group.length ? wins / group.length : null,
    };
  });
}

/** The emotional pattern that lost the most money, or null if none lost money. */
export function mostExpensiveEmotion(summary: EmotionSummary[]): EmotionSummary | null {
  const costly = summary
    .filter((s) => s.emotion !== "TENANG" && s.count > 0 && s.netPnl < 0)
    .sort((a, b) => a.netPnl - b.netPnl);
  return costly[0] ?? null;
}
