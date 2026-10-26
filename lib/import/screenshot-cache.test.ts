import { afterEach, describe, expect, it, vi } from "vitest";
import { extractedTradeSchema } from "./mt5";
import { hashImage, readCache, splitByImage, writeCache } from "./screenshot-cache";

const trade = (image: number | null, profit = 1) =>
  extractedTradeSchema.parse({
    symbol: "XAUUSD", side: "buy", volume: 0.01, open_price: 2000, close_price: 2001,
    open_time: null, close_time: "2026.10.22 09:30:00", profit, ticket: null, stop_loss: null, take_profit: null, image,
  });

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
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    writeCache({ abc: [trade(1, 9)] });
    expect(readCache().abc.trades[0].profit).toBe(9);

    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } });
    expect(readCache()).toEqual({});
    expect(() => writeCache({ abc: [] })).not.toThrow();
  });

  it("hashes the same bytes to the same key", async () => {
    const a = await hashImage(new Blob([new Uint8Array([1, 2, 3])]));
    expect(a).toBe(await hashImage(new Blob([new Uint8Array([1, 2, 3])])));
    expect(a).not.toBe(await hashImage(new Blob([new Uint8Array([1, 2, 4])])));
  });
});
