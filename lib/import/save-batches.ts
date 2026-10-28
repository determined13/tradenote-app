import type { TradeSource } from "@/lib/types/trade";
import { toTradeRows, type ExtractedTrade } from "./mt5";

const TARGET_ROWS = 1000;
const MAX_ROWS = 2000;

export type SaveBatch = { trades: ExtractedTrade[]; include: string[] };
export type SaveBatchesResult = { ok: true; batches: SaveBatch[] } | { ok: false; error: string };

/**
 * Keep all evidence for a selected position together, including richer later
 * screenshots. Unticketed trades must carry occurrences assigned over the whole
 * import before batching, so an excluded twin never changes another trade's ID.
 */
export function buildSaveBatches(trades: ExtractedTrade[], source: TradeSource, keep: ReadonlySet<string>): SaveBatchesResult {
  const groups = new Map<string, ExtractedTrade[]>();
  for (const trade of trades) {
    const fingerprint = toTradeRows([trade], source).rows[0]?.import_fingerprint;
    if (!fingerprint || !keep.has(fingerprint)) continue;
    const group = groups.get(fingerprint) ?? [];
    group.push(trade);
    if (group.length > MAX_ROWS) return {
      ok: false,
      error: "Satu posisi terbaca lebih dari 2.000 kali. Kurangi screenshot atau baris yang berulang, lalu baca ulang.",
    };
    groups.set(fingerprint, group);
  }
  const batches: SaveBatch[] = [];
  let current: SaveBatch = { trades: [], include: [] };
  for (const [fingerprint, group] of groups) {
    if (current.trades.length && current.trades.length + group.length > TARGET_ROWS) {
      batches.push(current);
      current = { trades: [], include: [] };
    }
    current.trades.push(...group);
    current.include.push(fingerprint);
  }
  if (current.trades.length) batches.push(current);
  return { ok: true, batches };
}
