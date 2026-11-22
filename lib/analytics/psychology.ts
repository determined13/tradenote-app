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

import { lotUnit } from "./lot-unit";

export type PsychTrade = {
  id: string;
  /** Market of the symbol; sizes are only compared within the same unit (lots or shares). */
  market?: string | null;
  /** Optional: lets the advice engine spot adding to a losing position. */
  entry_price?: number;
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
  /** The numbers behind the label, used by the advice engine. */
  emotionMeta: {
    /** Revenge: minutes between the losing close and this entry. */
    gapMinutes?: number;
    /** Revenge: this lot ÷ the losing trade's lot. */
    lotMultiplier?: number;
    /** Layering: stacked on a position that was still open. */
    stacked?: boolean;
    /** Layering: entry price of the previous same-side entry. */
    previousEntryPrice?: number;
  };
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

  // One pass in open order, so thousands of trades stay fast:
  // - `pending` holds earlier trades that have not closed yet at the current
  //   open time, smallest close time first; `lastClosed` is the latest one
  //   that has closed by then.
  // - `sides` remembers the last entry and a lazily pruned heap of still-open
  //   entries. A closed recent entry must never stand in for an older open one.
  const pending = new MinHeap<{ closeMs: number; index: number }>((a, b) => a.closeMs - b.closeMs || a.index - b.index);
  let lastClosed: { closeMs: number; index: number } | null = null;
  const sides = new Map<string, Side>();

  return sorted.map((trade, index) => {
    const openedAt = time(trade.opened_at);

    // The most recent trade that had already closed when this one opened.
    while (pending.size && pending.peek()!.closeMs <= openedAt) {
      const closed = pending.pop()!;
      if (!lastClosed || closed.closeMs > lastClosed.closeMs) lastClosed = closed;
    }
    const key = `${trade.symbol}\u0000${trade.direction}`;
    const side = sides.get(key);
    while (side?.active.size && side.active.peek()!.closeMs <= openedAt) side.active.pop();
    const result = label(trade, openedAt, lastClosed ? sorted[lastClosed.index] : null, side);

    if (trade.closed_at) pending.push({ closeMs: time(trade.closed_at), index });
    const closeMs = trade.closed_at ? time(trade.closed_at) : Infinity;
    const active = side?.active ?? new MinHeap<{ closeMs: number; index: number }>((a, b) => b.index - a.index);
    if (closeMs > openedAt) active.push({ closeMs, index });
    sides.set(key, {
      lastEntryMs: openedAt,
      lastEntryPrice: trade.entry_price,
      active,
    });
    return result;
  });

  function label(
    trade: T,
    openedAt: number,
    previous: T | null,
    side: Side | undefined,
  ): LabeledTrade<T> {
    if (previous && (previous.pnl ?? 0) < 0) {
      const gap = openedAt - time(previous.closed_at!);
      const comparable = lotUnit(trade.market) === lotUnit(previous.market);
      if (comparable && gap <= rules.revengeWindowMinutes * MINUTE && trade.quantity >= previous.quantity * rules.revengeLotMultiplier) {
        return {
          ...trade,
          emotion: "REVENGE TRADING",
          emotionReason: `Masuk ${minutes(gap)} menit setelah rugi, lot naik ${lot(previous.quantity)} → ${lot(trade.quantity)}`,
          emotionMeta: { gapMinutes: minutes(gap), lotMultiplier: trade.quantity / previous.quantity },
        };
      }
    }
    if (side?.active.size) {
      return {
        ...trade,
        emotion: "FOMO / LAYERING",
        emotionReason: `Menumpuk posisi ${trade.symbol} saat posisi sebelumnya masih terbuka`,
        emotionMeta: { stacked: true, previousEntryPrice: sorted[side.active.peek()!.index].entry_price },
      };
    }
    if (side && openedAt - side.lastEntryMs <= rules.layeringWindowMinutes * MINUTE) {
      return {
        ...trade,
        emotion: "FOMO / LAYERING",
        emotionReason: `Entry ${trade.symbol} lagi ${minutes(openedAt - side.lastEntryMs)} menit setelah entry sebelumnya`,
        emotionMeta: { stacked: false, previousEntryPrice: side.lastEntryPrice },
      };
    }
    return { ...trade, emotion: "TENANG", emotionReason: "Tidak ada pola emosi", emotionMeta: {} };
  }
}

type Side = { lastEntryMs: number; lastEntryPrice?: number; active: MinHeap<{ closeMs: number; index: number }> };

/** Small binary heap (smallest first). */
class MinHeap<T> {
  private items: T[] = [];
  constructor(private compare: (a: T, b: T) => number) {}
  get size() {
    return this.items.length;
  }
  peek() {
    return this.items[0];
  }
  push(item: T) {
    const a = this.items;
    a.push(item);
    for (let i = a.length - 1; i > 0; ) {
      const parent = (i - 1) >> 1;
      if (this.compare(a[i], a[parent]) >= 0) break;
      [a[i], a[parent]] = [a[parent], a[i]];
      i = parent;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.compare(a[l], a[m]) < 0) m = l;
        if (r < a.length && this.compare(a[r], a[m]) < 0) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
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
