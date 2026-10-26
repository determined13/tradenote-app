// Remembers, in this browser, the trades the AI read from each screenshot, so
// picking the same screenshot again does not spend AI quota. Keyed by a hash of
// the image file; stays on the user's device (localStorage) and is optional:
// every function works, and the app still reads, when storage is unavailable.

import type { ExtractedTrade } from "./mt5";

const KEY = "tradenote:screenshot-reads:v1";
const MAX_ENTRIES = 300;

type Entry = { trades: ExtractedTrade[]; at: number };

/** SHA-256 of the file's bytes, as hex. */
export async function hashImage(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function readCache(): Record<string, Entry> {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Saves trades per image hash, keeping the most recent entries. */
export function writeCache(entries: Record<string, ExtractedTrade[]>) {
  try {
    const at = Date.now();
    const all: Record<string, Entry> = { ...readCache() };
    for (const [hash, trades] of Object.entries(entries)) all[hash] = { trades, at };
    const kept = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_ENTRIES);
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full or blocked: reading still works, it just is not remembered.
  }
}

/**
 * One AI answer split per screenshot using each trade's 1-based `image`
 * number. Null when any trade has no valid number, so nothing is cached wrongly.
 */
export function splitByImage(trades: ExtractedTrade[], count: number): ExtractedTrade[][] | null {
  const out = Array.from({ length: count }, () => [] as ExtractedTrade[]);
  for (const t of trades) {
    if (!t.image || t.image < 1 || t.image > count) return null;
    out[t.image - 1].push(t);
  }
  return out;
}
