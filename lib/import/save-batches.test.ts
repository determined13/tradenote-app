import { describe, expect, it } from "vitest";
import { extractedTradeSchema, toTradeRows, withImportOccurrences, type ExtractedTrade } from "./mt5";
import { buildSaveBatches } from "./save-batches";

const trade = (changes: Partial<ExtractedTrade> = {}): ExtractedTrade => extractedTradeSchema.parse({
  symbol: "XAUUSD", side: "buy", volume: 0.01, open_price: 2000, close_price: 2001,
  open_time: "2026.10.22 09:20:00", close_time: "2026.10.22 09:30:00", profit: 1,
  ticket: "123456", image: 1, ...changes,
});

const fingerprints = (trades: ExtractedTrade[]) => toTradeRows(trades, "screenshot").rows.map((r) => r.import_fingerprint!);

describe("save batches", () => {
  it("keeps richer same-position evidence across the old 1000-row boundary together", () => {
    const trades = withImportOccurrences([
      ...Array.from({ length: 1000 }, (_, i) => trade({ ticket: String(123456 + i) })),
      trade({ volume: 0.02, profit: 2, stop_loss: 1990 }),
    ]);
    const kept = new Set(fingerprints(trades));
    const result = buildSaveBatches(trades, "screenshot", kept);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    const containing = result.batches.filter((batch) => batch.include.includes("T:123456"));
    expect(containing).toHaveLength(1);
    expect(containing[0].trades.filter((t) => t.ticket === "123456").map((t) => [t.volume, t.profit, t.stop_loss])).toEqual([
      [0.01, 1, null], [0.02, 2, 1990],
    ]);
    expect(result.batches.flatMap((batch) => batch.trades)).toHaveLength(trades.length);
    expect(new Set(result.batches.flatMap((batch) => batch.include))).toEqual(kept);
    expect(result.batches.flatMap((batch) => batch.include)).toHaveLength(kept.size);
    expect(result.batches.every((batch) => batch.trades.length <= 2000)).toBe(true);
  });

  it("preserves the selected unticketed twin when the first twin is excluded", () => {
    const trades = withImportOccurrences([trade({ ticket: null }), trade({ ticket: null })]);
    const [excluded, selected] = fingerprints(trades);
    const result = buildSaveBatches(trades, "screenshot", new Set([selected]));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.batches).toHaveLength(1);
    expect(result.batches[0].include).toEqual([selected]);
    expect(result.batches[0].trades).toHaveLength(1);
    expect(fingerprints(result.batches[0].trades)).toEqual([selected]);
    expect(fingerprints(result.batches[0].trades)).not.toContain(excluded);
  });

  it("allows a 1500-observation group without splitting its evidence", () => {
    const trades = Array.from({ length: 1500 }, () => trade());
    const result = buildSaveBatches(trades, "screenshot", new Set(["T:123456"]));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.batches).toHaveLength(1);
    expect(result.batches[0].include).toEqual(["T:123456"]);
    expect(result.batches[0].trades).toHaveLength(1500);
  });

  it("rejects a 2001-observation group before returning any saveable batches", () => {
    const trades = [trade({ ticket: "999999" }), ...Array.from({ length: 2001 }, () => trade())];
    const result = buildSaveBatches(trades, "screenshot", new Set(["T:999999", "T:123456"]));
    expect(result).toEqual({ ok: false, error: expect.stringContaining("2.000") });
    expect(result).not.toHaveProperty("batches");
  });
});
