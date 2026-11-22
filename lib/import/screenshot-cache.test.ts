import { afterEach, describe, expect, it, vi } from "vitest";
import { extractedTradeSchema } from "./mt5";
import { hashImage, mergeScreenshotReads, readCache, SCREENSHOT_CACHE_TTL, splitByImage, writeCache, type ScreenshotRead } from "./screenshot-cache";

const USER = "00000000-0000-4000-8000-000000000001";
const OTHER_USER = "00000000-0000-4000-8000-000000000002";
const HASH = "a".repeat(64);
const CACHE_KEY = `tradenote:screenshot-reads:v3:${USER}`;

const trade = (image: number | null, profit = 1) =>
  extractedTradeSchema.parse({
    symbol: "XAUUSD", side: "buy", volume: 0.01, open_price: 2000, close_price: 2001,
    open_time: null, close_time: "2026.10.22 09:30:00", profit, ticket: null, stop_loss: null, take_profit: null, image,
  });

const read = (changes: Partial<ScreenshotRead> = {}): ScreenshotRead => ({
  trades: [trade(1, 9)],
  detected: { number: "123456", currency: "USC", broker: "HF Markets" },
  facts: { kind: "screenshot", invalid: 0, unmatched: 0, unsupported: 0, reportedNet: null },
  invalid: 0,
  note: "Waktu buka tidak terlihat.",
  ...changes,
});

function storage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  return store;
}

describe("splitByImage", () => {
  it("groups trades by their screenshot number", () => {
    expect(splitByImage([trade(2, 5), trade(1, 3), trade(2, 7)], 3)?.map((l) => l.map((t) => t.profit))).toEqual([[3], [5, 7], []]);
  });

  it("refuses to split when a trade has no valid number", () => {
    expect(splitByImage([trade(1), trade(null)], 2)).toBeNull();
    expect(splitByImage([trade(3)], 2)).toBeNull();
  });
});

describe("browser memory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("remembers trades per image and keeps working without storage", () => {
    storage();
    writeCache(USER, { [HASH]: read() });
    expect(readCache(USER)[HASH]).toMatchObject(read());
    expect(readCache(OTHER_USER)).toEqual({});

    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } });
    expect(readCache(USER)).toEqual({});
    expect(() => writeCache(USER, { [HASH]: read() })).not.toThrow();
  });

  it("expires old reads and ignores legacy, malformed and future entries", () => {
    const store = storage();
    const now = Date.now();
    store.set("tradenote:screenshot-reads:v1", JSON.stringify({ [HASH]: { trades: [trade(1)], at: now } }));
    writeCache(USER, { [HASH]: read() }, now);
    expect(store.has("tradenote:screenshot-reads:v1")).toBe(false);
    expect(readCache(USER, now + SCREENSHOT_CACHE_TTL)).toEqual({});
    expect(readCache(USER, now - 1)).toEqual({});
    store.set(CACHE_KEY, JSON.stringify({ [HASH]: { ...read(), at: now, trades: [{ profit: 20 }] } }));
    expect(readCache(USER, now)).toEqual({});
    store.set(CACHE_KEY, "[]");
    expect(readCache(USER, now)).toEqual({});
  });

  it("does not cache partial, rejected or unattributed reads, or old occurrence numbers", () => {
    storage();
    writeCache(USER, { [HASH]: read({ invalid: 1 }) });
    expect(readCache(USER)).toEqual({});
    writeCache(USER, { [HASH]: read({ trades: [{ ...trade(1), close_time: null }] }) });
    expect(readCache(USER)).toEqual({});
    writeCache(USER, { [HASH]: read({ trades: [{ ...trade(1), occurrence: 12 }] }) });
    expect(readCache(USER)[HASH].trades[0].occurrence).toBeUndefined();
    expect(readCache("not-a-user")).toEqual({});
  });

  it("preserves compatible metadata and rejects conflicting cached accounts", () => {
    expect(mergeScreenshotReads([read(), read()])).toMatchObject({
      detected: { number: "123456", currency: "USC", broker: "HF Markets" },
      note: "Waktu buka tidak terlihat.", invalid: 0,
    });
    expect(mergeScreenshotReads([read(), read({ detected: { number: "654321", currency: "USC", broker: "HF Markets" } })])).toBeNull();
    expect(mergeScreenshotReads([read(), read({ detected: { number: "123456", currency: "USD", broker: "HF Markets" } })])).toBeNull();
    expect(mergeScreenshotReads([read(), read({ detected: { number: "123456", currency: "USC", broker: "Other broker" } })])).toBeNull();
    const partial = read({ invalid: 2, facts: { kind: "screenshot", invalid: 2, unmatched: 0, unsupported: 0, reportedNet: 9, reportedTotalKind: "net" } });
    expect(mergeScreenshotReads([partial])).toMatchObject({ invalid: 2, facts: partial.facts });
  });

  it("hashes the same bytes to the same key", async () => {
    const a = await hashImage(new Blob([new Uint8Array([1, 2, 3])]));
    expect(a).toBe(await hashImage(new Blob([new Uint8Array([1, 2, 3])])));
    expect(a).not.toBe(await hashImage(new Blob([new Uint8Array([1, 2, 4])])));
  });
});
