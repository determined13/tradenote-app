import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractedTradeSchema, toTradeRows, type ExtractedTrade } from "./mt5";
import { factsFromStatement, importQuality, type SourceFacts } from "./quality";
import { parseStatement } from "./statement";

const hf = readFileSync(new URL("./__fixtures__/hf-markets-daily.txt", import.meta.url), "utf8");

const trade: ExtractedTrade = extractedTradeSchema.parse({
  symbol: "XAUUSD",
  side: "buy",
  volume: 0.01,
  open_price: 2000,
  close_price: 2010,
  open_time: "2026.10.22 09:00:00",
  close_time: "2026.10.22 09:30:00",
  profit: 10,
  swap: -1,
  commission: 0.5,
  ticket: "1001",
  stop_loss: 1990,
  take_profit: null,
});
const facts = (over: Partial<SourceFacts> = {}): SourceFacts => ({
  kind: "positions",
  invalid: 0,
  unmatched: 0,
  unsupported: 0,
  reportedNet: null,
  ...over,
});

describe("reported totals", () => {
  it("reads Closed P/L from a daily statement and matches it", () => {
    const statement = parseStatement(hf)!;
    expect(statement.reportedNet).toBe(-1691.48);
    const q = importQuality(toTradeRows(statement.trades, "broker_report"), factsFromStatement(statement, 0), 0);
    expect(q.total).toEqual({ reported: -1691.48, read: -1691.48, diff: 0, matches: true });
    expect(q.unknown).toEqual([{ count: 31, text: "SL tidak ada di laporan Deals, jadi tidak dinilai soal SL" }]);
  });

  it("reads Total Net Profit from an MT5 PC report, tabs or spaces", () => {
    const table = "Positions\nTime\tPosition\tSymbol\tType\tVolume\tPrice\tS / L\tT / P\tTime\tPrice\tCommission\tSwap\tProfit\n";
    const row = "2026.10.22 09:00:00\t1001\tXAUUSD\tbuy\t0.01\t2000\t1990\t\t2026.10.22 09:30:00\t2010\t-0.5\t-1\t10\n";
    expect(parseStatement(`${table}${row}Results\nTotal Net Profit:\t8.5\tGross Profit:\t10`)!.reportedNet).toBe(8.5);
    expect(parseStatement(`${table}${row}Closed P/L: -1 691.48\n`)!.reportedNet).toBe(-1691.48);
    expect(parseStatement(`${table}${row}`)!.reportedNet).toBeNull();
  });
});

describe("importQuality", () => {
  it("says when the total does not match, using the net or the profit column", () => {
    const preview = toTradeRows([trade], "broker_report"); // net 10 - 1 - 0.5 = 8.5, profit column 10
    expect(importQuality(preview, facts({ reportedNet: 8.5 }), 0).total?.matches).toBe(true);
    expect(importQuality(preview, facts({ reportedNet: 10 }), 0).total?.matches).toBe(true);
    expect(importQuality(preview, facts({ reportedNet: 20 }), 0).total).toEqual({ reported: 20, read: 10, diff: 10, matches: false });
    expect(importQuality(preview, facts(), 0).total).toBeNull();
  });

  it("lists what was skipped and why", () => {
    const preview = toTradeRows([trade, { ...trade, ticket: "1002" }, { ...trade, ticket: "1003", close_time: null }], "broker_report");
    const q = importQuality(preview, facts({ invalid: 2, unmatched: 1, unsupported: 1 }), 1);
    expect(q).toMatchObject({ read: 2, selected: 1 });
    expect(q.skipped).toEqual([
      { count: 2, text: "baris tidak lengkap (harga, lot atau simbol tidak terbaca)" },
      { count: 1, text: "waktu tutup tidak terbaca" },
      { count: 1, text: "penutupan tanpa posisi pembuka di laporan ini (dibuka sebelum periode laporan)" },
      { count: 1, text: 'deal "in/out" (pembalikan posisi akun netting) belum bisa dibaca' },
      { count: 1, text: "centangnya kamu hapus" },
    ]);
  });

  it("notes screenshot gaps and overlaps", () => {
    const shot = { ...trade, ticket: null, stop_loss: null, open_time: null, image: 1 };
    const q = importQuality(toTradeRows([shot, { ...shot, image: 2 }], "screenshot"), facts({ kind: "screenshot" }), 0);
    expect(q.merged).toBe(1);
    expect(q.unknown.map((l) => [l.count, l.text.split(",")[0]])).toEqual([
      [1, "SL tidak terlihat di screenshot"],
      [1, "tanpa nomor tiket"],
      [1, "waktu buka tidak terbaca"],
    ]);
  });
});
