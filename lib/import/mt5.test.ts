import { describe, expect, it } from "vitest";
import { extractedTradeSchema, inferMarket, parseMt5Time, toTradeRows, withImportOccurrences, type ExtractedTrade } from "./mt5";

const base: ExtractedTrade = extractedTradeSchema.parse({
  symbol: "XAUUSD",
  side: "Sell",
  volume: 0.02,
  open_price: 2650.5,
  close_price: 2645.3,
  open_time: "2024.11.05 14:01:09",
  close_time: "2024.11.05 14:23:11",
  profit: 10.4,
  swap: -0.5,
  commission: -0.14,
  ticket: "#5123456",
  stop_loss: 0,
  take_profit: 2640,
});

describe("parseMt5Time", () => {
  it("reads MT5 dotted dates as WIB", () => {
    expect(parseMt5Time("2024.11.05 14:23:11")).toBe("2024-11-05T14:23:11+07:00");
  });
  it("accepts dashes and missing seconds", () => {
    expect(parseMt5Time("2024-1-5 9:05")).toBe("2024-01-05T09:05:00+07:00");
  });
  it("returns null for junk", () => {
    expect(parseMt5Time("kemarin")).toBeNull();
    expect(parseMt5Time(null)).toBeNull();
  });
  it("rejects calendar rollovers, invalid clock values and trailing junk", () => {
    for (const value of ["2026.02.31 14:00:00", "2025.02.29 14:00:00", "2026.04.31 14:00:00", "2026.10.22 24:00:00", "2026.10.22 14:00:60", "2026.10.22 14:00 junk"]) {
      expect(parseMt5Time(value)).toBeNull();
    }
    expect(parseMt5Time("2024.02.29 14:00:00")).toBe("2024-02-29T14:00:00+07:00");
  });
});

describe("inferMarket: stocks and bonds", () => {
  it.each([
    ["AAPL.US", "stocks"],
    ["#TSLA", "stocks"],
    ["NVDA.NAS", "stocks"],
    ["MSFT", "stocks"],
    ["AAPL.cash", "stocks"],
    ["BBCA.JK", "stocks"],
    ["TLKM.IDX", "stocks"],
    ["US10Y", "bonds"],
    ["US02Y", "bonds"],
    ["UST10Y", "bonds"],
    ["TNOTE", "bonds"],
    ["TLT", "bonds"],
    ["TLT.US", "bonds"],
    ["BUND", "bonds"],
    ["US500", "indices"],
    ["IHSG", "indices"],
    ["DXY", "indices"],
    ["XAUUSD", "commodities"],
    ["EURUSD.m", "forex"],
    ["GBPUSDc", "forex"],
    ["#XMRUSD", "crypto"],
    // Review: symbols that must not turn into stocks, forex or bonds.
    ["NASDAQ", "indices"],
    ["NASDAQ100", "indices"],
    ["NASUSD", "indices"],
    ["NAS", "indices"],
    ["DJI", "indices"],
    ["DJIA", "indices"],
    ["DJI30", "indices"],
    ["[DJI30]", "indices"],
    ["US30.cash", "indices"],
    ["GER40", "indices"],
    ["DE30", "indices"],
    ["HSI", "indices"],
    ["NDX", "indices"],
    ["CAC", "indices"],
    ["US30Y", "bonds"],
    ["CL", "futures"],
    ["ES", "futures"],
    ["GC", "futures"],
    ["CL.c", "futures"],
    ["PEPE", "crypto"],
    ["ARB", "crypto"],
    ["PEPEUSDT", "crypto"],
    ["BONDUSDT", "crypto"],
    ["ETHUSD.m", "crypto"],
    ["XTIUSD", "commodities"],
    ["UKOIL.cash", "commodities"],
    ["OIL", "commodities"],
    ["SOL.US", "stocks"],
    ["NVDA.NAS", "stocks"],
    ["BRK.B", "other"],
  ])("%s -> %s", (symbol, market) => expect(inferMarket(symbol)).toBe(market));
});

describe("inferMarket", () => {
  it.each([
    ["XAUUSDm", "commodities"],
    ["EURUSD.pro", "forex"],
    ["BTCUSD", "crypto"],
    ["#XMRUSD", "crypto"],
    ["US30", "indices"],
    ["NAS100", "indices"],
    ["AAPL", "stocks"],
  ])("%s → %s", (symbol, market) => expect(inferMarket(symbol)).toBe(market));
});

describe("toTradeRows", () => {
  it("maps an MT5 position to a closed trade", () => {
    const { rows, rejected } = toTradeRows([base], "screenshot");
    expect(rejected).toEqual([]);
    expect(rows[0]).toMatchObject({
      symbol: "XAUUSD",
      market: "commodities",
      direction: "short",
      status: "closed",
      entry_price: 2650.5,
      exit_price: 2645.3,
      quantity: 0.02,
      stop_loss: null, // 0 means "not set" in MT5
      take_profit: 2640,
      fees: 0.14,
      swap: -0.5,
      pnl: 9.76, // 10.40 - 0.50 - 0.14
      opened_at: "2024-11-05T14:01:09+07:00",
      closed_at: "2024-11-05T14:23:11+07:00",
      ticket: "5123456",
      source: "screenshot",
      import_fingerprint: "T:5123456",
    });
  });

  it("treats a positive commission as a cost too", () => {
    const { rows } = toTradeRows([{ ...base, commission: 0.14 }], "broker_report");
    expect(rows[0].pnl).toBe(9.76);
  });

  it("uses the close time as open time when only one time is shown", () => {
    const { rows } = toTradeRows([{ ...base, open_time: null }], "screenshot");
    expect(rows[0].opened_at).toBe(rows[0].closed_at);
  });

  it("keeps one copy of a trade seen in two screenshots, but not of twins in one (audit #6)", () => {
    const noTicket = { ...base, ticket: null };
    // Same ticketed trade twice, and the same unticketed trade in screenshots 1 and 2.
    const overlap = toTradeRows([base, base, { ...noTicket, image: 1 }, { ...noTicket, image: 2 }], "screenshot");
    expect(overlap.rows).toHaveLength(2);
    expect(overlap.rows[1].import_fingerprint).toBe("S|XAUUSD|sell|0.02|2650.5|2645.3|2024-11-05T14:23:11|10.4");
    // Two identical-looking trades in the same screenshot are two trades.
    const twins = toTradeRows([{ ...noTicket, image: 1 }, { ...noTicket, image: 1 }], "screenshot");
    expect(twins.rows.map((r) => r.import_fingerprint)).toEqual([
      "S|XAUUSD|sell|0.02|2650.5|2645.3|2024-11-05T14:23:11|10.4",
      "S|XAUUSD|sell|0.02|2650.5|2645.3|2024-11-05T14:23:11|10.4#1",
    ]);
  });

  it("tags trades whose source does not show a stop loss (audit #11)", () => {
    expect(toTradeRows([{ ...base, stop_loss: null }], "broker_report").rows[0].tags).toEqual(["sl-unknown"]);
    expect(toTradeRows([{ ...base, stop_loss: 0 }], "broker_report").rows[0]).toMatchObject({ stop_loss: null, tags: ["sl-none"] });
  });

  it("keeps unticketed twins distinct across save batches and recomputes stale occurrences", () => {
    const noTicket = { ...base, ticket: null, image: 1 };
    const trades = withImportOccurrences([
      ...Array.from({ length: 999 }, (_, i) => ({ ...base, ticket: String(100000 + i) })),
      { ...noTicket, occurrence: 9 }, { ...noTicket, occurrence: 9 },
    ]);
    const all = toTradeRows(trades, "screenshot").rows;
    const batches = [trades.slice(0, 1000), trades.slice(1000)].flatMap((batch) => toTradeRows(batch, "screenshot").rows);
    expect(trades.slice(-2).map((trade) => trade.occurrence)).toEqual([0, 1]);
    expect(batches.map((row) => row.import_fingerprint)).toEqual(all.map((row) => row.import_fingerprint));
    expect(new Set(batches.map((row) => row.import_fingerprint)).size).toBe(1001);
    const excludedFirstTwin = all[999].import_fingerprint;
    const selected = new Set(all.filter((row) => row.import_fingerprint !== excludedFirstTwin).map((row) => row.import_fingerprint));
    const saved = batches.filter((row) => selected.has(row.import_fingerprint));
    expect(saved).toHaveLength(1000);
    expect(saved.at(-1)?.import_fingerprint).toBe(all[1000].import_fingerprint);
    expect(saved.some((row) => row.import_fingerprint === excludedFirstTwin)).toBe(false);
  });

  it("rejects trades with unreadable or impossible times", () => {
    const { rows, rejected } = toTradeRows(
      [
        { ...base, close_time: null },
        { ...base, ticket: "2", open_time: "2024.11.05 15:00:00" },
      ],
      "screenshot",
    );
    expect(rows).toHaveLength(0);
    expect(rejected.map((r) => r.reason)).toEqual(["Waktu tutup tidak terbaca", "Waktu buka setelah waktu tutup"]);
  });

  it("keeps only the digits of a ticket", () => {
    const parse = (ticket: unknown) => extractedTradeSchema.parse({ ...base, ticket }).ticket;
    expect(parse("#81234567")).toBe("81234567");
    expect(parse("81234567Function(Swap: 0.00) -> swap: 0")).toBe("81234567");
    expect(parse(81234567)).toBe("81234567");
    expect(parse("n/a")).toBeNull();
    expect(parse(null)).toBeNull();
  });

  it("schema rejects invalid sides and prices", () => {
    expect(extractedTradeSchema.safeParse({ ...base, side: "long" }).success).toBe(false);
    expect(extractedTradeSchema.safeParse({ ...base, open_price: 0 }).success).toBe(false);
  });
});
