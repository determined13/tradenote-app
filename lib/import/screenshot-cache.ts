// Optional browser memory, isolated by signed-in user and reader version.
import { z } from "zod";
import { sameBrokerName, type DetectedAccount } from "./accounts";
import { extractedTradeSchema, toTradeRows, type ExtractedTrade } from "./mt5";
import type { SourceFacts } from "./quality";

// v3: reads carry the account currency the amounts were read in.
const KEY = "tradenote:screenshot-reads:v3";
const MAX_ENTRIES = 300;
export const SCREENSHOT_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const HASH = /^[a-f0-9]{64}$/;
const readSchema = z.object({
  trades: z.array(extractedTradeSchema).max(5000),
  detected: z.object({
    number: z.string().regex(/^\d{3,20}$/).nullable(),
    currency: z.enum(["USD", "USC", "IDR"]).nullable(),
    broker: z.string().max(80).nullable(),
  }),
  facts: z.object({
    kind: z.literal("screenshot"),
    invalid: z.number().int().nonnegative(),
    unmatched: z.number().int().nonnegative(),
    unsupported: z.number().int().nonnegative(),
    reportedNet: z.number().finite().nullable(),
    reportedTotalKind: z.enum(["net", "gross", "unknown"]).optional(),
  }),
  invalid: z.number().int().nonnegative(),
  note: z.string().max(10000).nullable(),
});
const entrySchema = readSchema.extend({ at: z.number().finite().positive() });

export type ScreenshotRead = {
  trades: ExtractedTrade[];
  detected: DetectedAccount;
  facts: SourceFacts;
  invalid: number;
  note: string | null;
};
type Entry = ScreenshotRead & { at: number };

/** Partial reads must be retried, rather than remembered as complete screenshots. */
export function canCacheScreenshotRead(read: ScreenshotRead): boolean {
  return read.facts.kind === "screenshot" && read.trades.length > 0 && read.invalid === 0 &&
    read.facts.invalid === 0 && read.facts.unmatched === 0 && read.facts.unsupported === 0 &&
    toTradeRows(read.trades, "screenshot").rejected.length === 0;
}

function scopedKey(userScope: string): string | null {
  return z.uuid().safeParse(userScope).success ? `${KEY}:${userScope}` : null;
}

/** SHA-256 of the file's bytes, as hex. */
export async function hashImage(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function readCache(userScope: string, now = Date.now()): Record<string, Entry> {
  const key = scopedKey(userScope);
  if (!key) return {};
  try {
    // Old shared reads have neither metadata nor a user boundary; never reuse them.
    localStorage.removeItem("tradenote:screenshot-reads:v1");
    // v2 reads may hold Rupiah amounts cut to hundreds ("150.000" read as 150).
    localStorage.removeItem(`tradenote:screenshot-reads:v2:${userScope}`);
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const entries: [string, Entry][] = [];
    for (const [hash, raw] of Object.entries(value)) {
      if (!HASH.test(hash)) continue;
      const parsed = entrySchema.safeParse(raw);
      if (!parsed.success || parsed.data.at > now || now - parsed.data.at >= SCREENSHOT_CACHE_TTL) continue;
      if (canCacheScreenshotRead(parsed.data)) entries.push([hash, parsed.data]);
    }
    return Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, MAX_ENTRIES));
  } catch {
    return {};
  }
}

/** Saves trades per image hash, keeping the most recent entries. */
export function writeCache(userScope: string, entries: Record<string, ScreenshotRead>, now = Date.now()) {
  const key = scopedKey(userScope);
  if (!key) return;
  try {
    const all = readCache(userScope, now);
    for (const [hash, read] of Object.entries(entries)) {
      const parsed = readSchema.safeParse(read);
      if (!HASH.test(hash) || !parsed.success || !canCacheScreenshotRead(parsed.data)) continue;
      // Occurrences are recomputed over the complete current selection.
      const trades = parsed.data.trades.map((trade) => {
        const copy = { ...trade };
        delete copy.occurrence;
        return copy;
      });
      all[hash] = { ...parsed.data, trades, at: now };
    }
    const kept = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_ENTRIES);
    localStorage.setItem(key, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full or blocked: reading still works, it just is not remembered.
  }
}

/** Conflicting account context must be imported separately, never silently guessed. */
export function mergeScreenshotReads(reads: ScreenshotRead[]): Omit<ScreenshotRead, "trades"> | null {
  const detected: DetectedAccount = { number: null, currency: null, broker: null };
  for (const read of reads) {
    const next = read.detected;
    if ((detected.number && next.number && detected.number !== next.number) ||
        (detected.currency && next.currency && detected.currency !== next.currency) ||
        (detected.broker && next.broker && !sameBrokerName(detected.broker, next.broker))) return null;
    detected.number ??= next.number;
    detected.currency ??= next.currency;
    detected.broker ??= next.broker;
  }
  return {
    detected,
    invalid: reads.reduce((sum, read) => sum + read.invalid, 0),
    note: [...new Set(reads.map((read) => read.note).filter(Boolean))].join(" ") || null,
    facts: {
      kind: "screenshot",
      invalid: reads.reduce((sum, read) => sum + read.facts.invalid, 0),
      unmatched: reads.reduce((sum, read) => sum + read.facts.unmatched, 0),
      unsupported: reads.reduce((sum, read) => sum + read.facts.unsupported, 0),
      // A batch total cannot safely be attributed to each individual screenshot.
      reportedNet: reads.length === 1 ? reads[0].facts.reportedNet : null,
      reportedTotalKind: reads.length === 1 ? reads[0].facts.reportedTotalKind : "unknown",
    },
  };
}

/**
 * One AI answer split per screenshot using each trade's 1-based `image`
 * number. Null when any trade has no valid number, so nothing is cached wrongly.
 */
export function splitByImage(trades: ExtractedTrade[], count: number): ExtractedTrade[][] | null {
  if (!Number.isInteger(count) || count < 1) return null;
  const out = Array.from({ length: count }, () => [] as ExtractedTrade[]);
  for (const t of trades) {
    if (!t.image || !Number.isInteger(t.image) || t.image < 1 || t.image > count) return null;
    out[t.image - 1].push(t);
  }
  return out;
}
