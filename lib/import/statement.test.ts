import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { labelEmotions } from "@/lib/analytics/psychology";
import * as mt5 from "./mt5";
import { extractedTradeSchema, toTradeRows } from "./mt5";
import { parseStatement } from "./statement";

// A real HF Markets daily statement (cent account), with name and account numbers replaced.
const hf = readFileSync(new URL("./__fixtures__/hf-markets-daily.txt", import.meta.url), "utf8");

describe("parseStatement: deals report (HF Markets)", () => {
  const result = parseStatement(hf)!;

  it("finds every closed trade and the account currency", () => {
    expect(result.format).toBe("deals");
    expect(result.currency).toBe("USC");
    expect(result.accountNumber).toBe("100000000");
    expect(result.broker).toBe("HF Markets");
    expect(result.trades).toHaveLength(31);
    expect(result.unmatched).toBe(0);
  });

  it("matches the statement's Closed P/L exactly", () => {
    const total = result.trades.reduce((sum, t) => sum + t.profit, 0);
    expect(Math.round(total * 100) / 100).toBe(-1691.48);
  });

  it("pairs each close with the open it closed, using the price implied by its profit", () => {
    // sell 0.01 at 4096.90 with +27.70 closed the buy 0.01 at 4069.20 opened 08:45:49
    expect(result.trades[1]).toMatchObject({
      symbol: "XAUUSDc",
      side: "buy",
      volume: 0.01,
      open_price: 4069.2,
      close_price: 4096.9,
      open_time: "2026.10.22 08:45:49",
      close_time: "2026.10.22 09:15:13",
      profit: 27.7,
      // The position ID (its opening order), same as in a Positions report.
      ticket: "22670511281",
    });
    // The last 0.11 close (22:00:33) belongs to the 21:42 buy, not the earlier 18:09 one.
    expect(result.trades.at(-1)).toMatchObject({ volume: 0.11, open_price: 4032.88, open_time: "2026.10.22 21:42:38" });
    expect(result.trades.find((t) => t.open_time === "2026.10.22 18:09:20")).toMatchObject({ open_price: 4056.64, profit: -291.5 });
  });

  it("marks the ten margin stop-outs from their [so …] comments", () => {
    const stopOuts = result.trades.filter((t) => t.close_reason === "stop-out");
    expect(stopOuts).toHaveLength(10);
    expect(stopOuts.every((t) => t.close_time!.startsWith("2026.10.22 2"))).toBe(true);
  });

  it("produces valid rows for saving, and emotion labels", () => {
    for (const t of result.trades) expect(extractedTradeSchema.safeParse(t).success).toBe(true);
    const { rows, rejected } = toTradeRows(result.trades, "broker_report");
    expect(rejected).toEqual([]);
    expect(new Set(rows.map((r) => r.import_fingerprint)).size).toBe(31);
    const labels = labelEmotions(rows.map((r, i) => ({ ...r, id: String(i), opened_at: r.opened_at!, closed_at: r.closed_at!, pnl: r.pnl! })));
    expect(labels.some((t) => t.emotion === "FOMO / LAYERING")).toBe(true);
  });
});

describe("parseStatement: audit regressions", () => {
  const t = (cells: (string | number)[]) => cells.join("\t");
  const header = t(["Time", "Deal", "Symbol", "Type", "Direction", "Volume", "Price", "Order", "Commission", "Fee", "Swap", "Profit", "Balance", "Comment"]);
  const deals = (...rows: (string | number)[][]) => [header, ...rows.map(t)].join("\n");

  it("reads close-by ('out by') closes and reports reversals it cannot rebuild (#3)", () => {
    const r = parseStatement(
      deals(
        ["2026.10.22 09:00:00", "1", "XAUUSD", "buy", "in", "0.1", "2650.00", "101", "0", "0", "0", "0", "", ""],
        ["2026.10.22 09:10:00", "2", "XAUUSD", "sell", "out", "0.1", "2651.00", "102", "0", "0", "0", "10", "", ""],
        ["2026.10.22 10:00:00", "3", "XAUUSD", "buy", "in", "0.1", "2650.00", "103", "0", "0", "0", "0", "", ""],
        ["2026.10.22 10:05:00", "4", "XAUUSD", "sell", "out by", "0.1", "2652.00", "104", "0", "0", "0", "20", "", ""],
        ["2026.10.22 11:00:00", "5", "XAUUSD", "sell", "in/out", "0.2", "2655.00", "105", "0", "0", "0", "5", "", ""],
      ),
    )!;
    expect(r.trades.map((x) => x.profit)).toEqual([10, 20]);
    expect(r).toMatchObject({ unmatched: 0, unsupported: 1 });
  });

  it("counts the Fee column on both sides (#5)", () => {
    const r = parseStatement(
      deals(
        ["2026.10.22 09:00:00", "1", "XAUUSD", "buy", "in", "0.1", "2650.00", "101", "-1", "-2", "0", "0", "", ""],
        ["2026.10.22 09:10:00", "2", "XAUUSD", "sell", "out", "0.1", "2651.00", "102", "-1", "-2", "0", "10", "", ""],
      ),
    )!;
    expect(r.trades[0].commission).toBe(-6);
    const { toTradeRows } = mt5;
    expect(toTradeRows(r.trades, "broker_report").rows[0].pnl).toBe(4);
  });

  it("gives Positions and Deals reports the same trade identity, merging partial closes (#6)", () => {
    const fromDeals = parseStatement(
      deals(
        ["2026.10.22 09:00:00", "1001", "XAUUSD", "buy", "in", "0.2", "2650.00", "2001", "0", "0", "0", "0", "", ""],
        ["2026.10.22 09:10:00", "1002", "XAUUSD", "sell", "out", "0.1", "2651.00", "2002", "0", "0", "0", "10", "", ""],
        ["2026.10.22 09:20:00", "1003", "XAUUSD", "sell", "out", "0.1", "2653.00", "2003", "0", "0", "0", "30", "", ""],
      ),
    )!;
    expect(fromDeals.trades).toEqual([
      expect.objectContaining({ ticket: "2001", volume: 0.2, open_price: 2650, close_price: 2652, close_time: "2026.10.22 09:20:00", profit: 40 }),
    ]);
    const fromPositions = parseStatement(
      [
        t(["Time", "Position", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "Price", "Commission", "Swap", "Profit"]),
        t(["2026.10.22 09:00:00", "2001", "XAUUSD", "buy", "0.2", "2650.00", "", "", "2026.10.22 09:20:00", "2652.00", "0", "0", "40"]),
      ].join("\n"),
    )!;
    const fp = (x: typeof fromDeals) => mt5.toTradeRows(x.trades, "broker_report").rows[0].import_fingerprint;
    expect(fp(fromDeals)).toBe(fp(fromPositions));
    expect(fp(fromDeals)).toBe("T:2001");
  });

  it("retains stable closing components for initial, complete and disjoint partial imports", () => {
    const opening = ["2026.10.22 09:00:00", "1001", "XAUUSD", "buy", "in", "0.2", "2650", "2001", "-2", "0", "0", "0", "", ""];
    const first = ["2026.10.22 09:10:00", "1002", "XAUUSD", "sell", "out", "0.1", "2651", "2002", "-0.5", "0", "0", "10", "", ""];
    const second = ["2026.10.22 09:20:00", "1003", "XAUUSD", "sell", "out", "0.1", "2653", "2003", "-0.5", "0", "0", "30", "", ""];
    const initial = parseStatement(deals(opening, first))!.trades[0];
    const complete = parseStatement(deals(opening, first, second))!.trades[0];
    const disjoint = parseStatement(deals(opening, second))!.trades[0];
    expect([initial.ticket, complete.ticket, disjoint.ticket]).toEqual(["2001", "2001", "2001"]);
    expect(initial.closed_deals).toEqual([expect.objectContaining({ ticket: "1002", volume: 0.1, profit: 10, commission: -1.5 })]);
    expect(complete.closed_deals?.map((d) => d.ticket)).toEqual(["1002", "1003"]);
    expect(disjoint.closed_deals).toEqual([complete.closed_deals![1]]);
    // Old imports used these closing IDs, so reconciliation can find both aliases.
    expect(complete.closed_deals?.map((d) => `T:${d.ticket}`)).toEqual(["T:1002", "T:1003"]);
    expect(extractedTradeSchema.parse(complete).closed_deals).toEqual(complete.closed_deals);
    expect(parseStatement(deals(opening, first, first, second))!.trades[0]).toEqual(complete);
  });

  it("attaches known closing identities to Positions without requiring a Deals table for snapshots", () => {
    const positions = [
      t(["Time", "Position", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "Price", "Commission", "Swap", "Profit"]),
      t(["2026.10.22 09:00:00", "2001", "XAUUSD", "buy", "0.1", "2650", "", "", "2026.10.22 09:10:00", "2651", "0", "0", "10"]),
    ].join("\n");
    const details = deals(
      ["2026.10.22 09:00:00", "1001", "XAUUSD", "buy", "in", "0.1", "2650", "2001", "0", "0", "0", "0", "", ""],
      ["2026.10.22 09:10:00", "1002", "XAUUSD", "sell", "out", "0.1", "2651", "2002", "0", "0", "0", "10", "", ""],
    );
    expect(parseStatement(positions)!.trades[0].closed_deals).toBeUndefined();
    expect(parseStatement(`${positions}\nDeals\n${details}`)!.trades[0].closed_deals?.map((d) => d.ticket)).toEqual(["1002"]);
  });

  it("uses authoritative position snapshots to identify converted-currency deals", () => {
    const positions = [
      t(["Time", "Position", "Symbol", "Type", "Volume", "Price", "Time", "Price", "Commission", "Swap", "Profit"]),
      t(["2026.10.22 09:00:00", "2001", "EURJPY", "buy", "0.1", "160", "2026.10.22 09:30:00", "162", "0", "0", "17.32"]),
      t(["2026.10.22 09:05:00", "2002", "EURJPY", "buy", "0.1", "161", "2026.10.22 09:30:00", "162", "0", "0", "8.66"]),
    ].join("\n");
    const details = deals(
      ["2026.10.22 09:00:00", "1001", "EURJPY", "buy", "in", "0.1", "160", "2001", "0", "0", "0", "0", "", ""],
      ["2026.10.22 09:05:00", "1002", "EURJPY", "buy", "in", "0.1", "161", "2002", "0", "0", "0", "0", "", ""],
      ["2026.10.22 09:30:00", "1003", "EURJPY", "sell", "out", "0.1", "162", "2003", "0", "0", "0", "17.32", "", ""],
      ["2026.10.22 09:30:00", "1004", "EURJPY", "sell", "out", "0.1", "162", "2004", "0", "0", "0", "8.66", "", ""],
    );
    const result = parseStatement(`${positions}\nDeals\n${details}`)!;
    expect(result.trades.map((trade) => trade.closed_deals?.map((deal) => deal.ticket))).toEqual([["1003"], ["1004"]]);
  });

  it("omits full deal evidence that contradicts a Positions snapshot's money", () => {
    const positions = (profit: string, commission = "0") => [
      t(["Time", "Position", "Symbol", "Type", "Volume", "Price", "Time", "Price", "Commission", "Swap", "Profit"]),
      t(["2026.10.22 09:00:00", "2001", "XAUUSD", "buy", "0.1", "2650", "2026.10.22 09:10:00", "2651", commission, "0", profit]),
    ].join("\n");
    const details = deals(
      ["2026.10.22 09:00:00", "1001", "XAUUSD", "buy", "in", "0.1", "2650", "2001", "0", "0", "0", "0", "", ""],
      ["2026.10.22 09:10:00", "1002", "XAUUSD", "sell", "out", "0.1", "2651", "2002", "0", "0", "0", "10", "", ""],
    );
    for (const snapshot of [positions("20"), positions("10", "-1")]) {
      const result = parseStatement(`${snapshot}\nDeals\n${details}`)!;
      expect(result.trades[0].closed_deals).toBeUndefined();
      expect(result.trades).toHaveLength(1);
      expect(result.invalid).toBe(0);
    }
  });

  it("keeps partial coverage and a different displayed last-exit price as snapshot evidence", () => {
    const positions = [
      t(["Time", "Position", "Symbol", "Type", "Volume", "Price", "Time", "Price", "Commission", "Swap", "Profit"]),
      t(["2026.10.22 09:00:00", "2001", "XAUUSD", "buy", "0.2", "2650", "2026.10.22 09:20:00", "2653", "0", "0", "40"]),
    ].join("\n");
    const opening = ["2026.10.22 09:00:00", "1001", "XAUUSD", "buy", "in", "0.2", "2650", "2001", "0", "0", "0", "0", "", ""];
    const first = ["2026.10.22 09:10:00", "1002", "XAUUSD", "sell", "out", "0.1", "2651", "2002", "0", "0", "0", "10", "", ""];
    const last = ["2026.10.22 09:20:00", "1003", "XAUUSD", "sell", "out", "0.1", "2653", "2003", "0", "0", "0", "30", "", ""];
    const partial = parseStatement(`${positions}\nDeals\n${deals(opening, first)}`)!.trades[0];
    const complete = parseStatement(`${positions}\nDeals\n${deals(opening, first, last)}`)!.trades[0];
    expect(partial.closed_deals?.map((deal) => deal.ticket)).toEqual(["1002"]);
    expect(complete.closed_deals?.map((deal) => deal.ticket)).toEqual(["1002", "1003"]);
    expect(complete.close_price).toBe(2653);
  });

  it("reports malformed deal values before discarding them", () => {
    const result = parseStatement(deals(
      ["2026.10.22 09:00:00", "1001", "XAUUSD", "buy", "in", "0.1", "2650", "2001", "0", "0", "0", "0", "", ""],
      ["2026.10.22 09:05:00", "1002", "XAUUSD", "sell", "out", "0.1", "BROKEN", "2002", "0", "0", "0", "10", "", ""],
      ["2026.10.22 09:10:00", "1003", "XAUUSD", "sell", "out", "0.1", "2651", "2003", "0", "0", "0", "10", "", ""],
    ))!;
    expect(result).toMatchObject({ invalid: 1, unmatched: 0, unsupported: 0 });
    expect(result.trades).toHaveLength(1);
  });

  it("keeps fractional opening costs in components until partial closes are summed", () => {
    const result = parseStatement(deals(
      ["2026.10.22 09:00:00", "1001", "XAUUSD", "buy", "in", "0.3", "2650", "2001", "-0.01", "0", "0", "0", "", ""],
      ...[1, 2, 3].map((i) => [`2026.10.22 09:${i}0:00`, String(1001 + i), "XAUUSD", "sell", "out", "0.1", "2651", String(2001 + i), "0", "0", "0", "10", "", ""]),
    ))!.trades[0];
    const costs = result.closed_deals!.reduce((sum, deal) => sum + deal.commission, 0);
    expect(Math.round(costs * 100) / 100).toBe(-0.01);
    expect(result.commission).toBe(-0.01);
  });

  it("rebuilds a netting close of several opens (#7)", () => {
    const r = parseStatement(
      deals(
        ["2026.10.22 09:00:00", "1", "XAUUSD", "buy", "in", "0.1", "2650.00", "301", "0", "0", "0", "0", "", ""],
        ["2026.10.22 09:05:00", "2", "XAUUSD", "buy", "in", "0.1", "2652.00", "302", "0", "0", "0", "0", "", ""],
        ["2026.10.22 09:10:00", "3", "XAUUSD", "sell", "out", "0.2", "2655.00", "303", "0", "0", "0", "80", "", ""],
      ),
    )!;
    expect(r.unmatched).toBe(0);
    expect(r.trades).toEqual([expect.objectContaining({ volume: 0.2, open_price: 2651, open_time: "2026.10.22 09:00:00", profit: 80 })]);
    expect(r.trades[0].closed_deals).toEqual([expect.objectContaining({ ticket: "3", volume: 0.2, open_price: 2651, profit: 80 })]);
  });

  it("keeps a declared netting position and average entry through partial closes", () => {
    const report = "Account: 5566778 (USD, Netting)\n" + deals(
      ["2026.10.22 09:00:00", "1001", "XAUUSD", "buy", "in", "0.1", "2650", "2001", "0", "0", "0", "0", "", ""],
      ["2026.10.22 09:05:00", "1002", "XAUUSD", "buy", "in", "0.1", "2652", "2002", "0", "0", "0", "0", "", ""],
      ["2026.10.22 09:10:00", "1003", "XAUUSD", "sell", "out", "0.1", "2653", "2003", "0", "0", "0", "20", "", ""],
      ["2026.10.22 09:20:00", "1004", "XAUUSD", "sell", "out", "0.1", "2654", "2004", "0", "0", "0", "30", "", ""],
    );
    const result = parseStatement(report)!;
    expect(result).toMatchObject({ unmatched: 0, unsupported: 0 });
    expect(result.trades).toEqual([expect.objectContaining({ ticket: "2001", volume: 0.2, open_price: 2651, profit: 50 })]);
    expect(result.trades[0].closed_deals?.map((d) => ({ ticket: d.ticket, open_price: d.open_price }))).toEqual([
      { ticket: "1003", open_price: 2651 }, { ticket: "1004", open_price: 2651 },
    ]);
  });

  it("reports ambiguous partial netting instead of inventing different position identities", () => {
    const r = parseStatement(deals(
      ["2026.10.22 09:00:00", "1001", "XAUUSD", "buy", "in", "0.1", "2650", "2001", "0", "0", "0", "0", "", ""],
      ["2026.10.22 09:05:00", "1002", "XAUUSD", "buy", "in", "0.1", "2652", "2002", "0", "0", "0", "0", "", ""],
      ["2026.10.22 09:10:00", "1003", "XAUUSD", "sell", "out", "0.1", "2653", "2003", "0", "0", "0", "20", "", ""],
    ))!;
    expect(r).toMatchObject({ trades: [], unsupported: 1, invalid: 0 });
  });

  it("knows when stop losses are unknown (Deals) versus empty (Positions) (#11)", () => {
    const fromDeals = parseStatement(
      deals(
        ["2026.10.22 09:00:00", "1", "XAUUSD", "buy", "in", "0.1", "2650.00", "101", "0", "0", "0", "0", "", ""],
        ["2026.10.22 09:10:00", "2", "XAUUSD", "sell", "out", "0.1", "2651.00", "102", "0", "0", "0", "10", "", ""],
      ),
    )!;
    expect(fromDeals.trades[0].stop_loss).toBeNull();
  });
});

describe("parseStatement: other shapes", () => {
  it("reads an MT5 positions table", () => {
    const text = [
      "Trade History Report",
      "Name:\tTest\tAccount:\t5566778 (USD, Broker-Live, real, Hedge)\tCompany:\tExample Markets Ltd",
      "Positions",
      ["Time", "Position", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "Price", "Commission", "Swap", "Profit"].join("\t"),
      ["2026.10.22 08:15:02", "81240001", "XAUUSD", "buy", "0.03", "2661.20", "2655.00", "2675.00", "2026.10.22 10:02:48", "2668.90", "-0.21", "0.00", "23.10"].join("\t"),
      ["2026.10.22 11:30:11", "81240077", "EURUSD", "sell", "0.20", "1.08710", "1.08900", "", "2026.10.22 11:58:40", "1.08905", "-1.40", "0.00", "-39.00"].join("\t"),
      "Orders",
    ].join("\n");
    const result = parseStatement(text)!;
    expect(result).toMatchObject({ format: "positions", accountNumber: "5566778", currency: "USD", broker: "Example Markets" });
    expect(result.trades).toEqual([
      expect.objectContaining({ symbol: "XAUUSD", side: "buy", open_price: 2661.2, close_price: 2668.9, profit: 23.1, stop_loss: 2655, take_profit: 2675, ticket: "81240001" }),
      expect.objectContaining({ symbol: "EURUSD", side: "sell", close_time: "2026.10.22 11:58:40", profit: -39, take_profit: null }),
    ]);
  });

  it("takes close reasons for positions from the Deals table", () => {
    const t = (cells: string[]) => cells.join("\t");
    const text = [
      t(["Time", "Position", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "Price", "Commission", "Swap", "Profit"]),
      t(["2026.10.22 08:15:02", "1", "XAUUSD", "buy", "0.1", "2661.20", "", "", "2026.10.22 10:02:48", "2650.00", "0", "0", "-112.00"]),
      t(["2026.10.22 11:00:00", "2", "XAUUSD", "buy", "0.1", "2655.00", "2650", "2670", "2026.10.22 11:30:00", "2670.00", "0", "0", "150.00"]),
      "Deals",
      t(["Time", "Deal", "Symbol", "Type", "Direction", "Volume", "Price", "Order", "Commission", "Fee", "Swap", "Profit", "Balance", "Comment"]),
      t(["2026.10.22 10:02:48", "11", "XAUUSD", "sell", "out", "0.1", "2650.00", "9", "0", "0", "0", "-112.00", "888", "[so 12.30%/40.00/325.00]"]),
      t(["2026.10.22 11:30:00", "12", "XAUUSD", "sell", "out", "0.1", "2670.00", "10", "0", "0", "0", "150.00", "1038", "[tp 2670.00]"]),
    ].join("\n");
    expect(parseStatement(text)!.trades.map((x) => x.close_reason)).toEqual(["stop-out", "tp"]);
  });

  it("counts closes whose open is not in the report", () => {
    const text = [
      ["Time", "Deal", "Symbol", "Type", "Direction", "Volume", "Price", "Order", "Commission", "Fee", "Swap", "Profit"].join("\t"),
      ["2026.10.22 09:00:00", "1", "XAUUSD", "sell", "out", "0.01", "2650.00", "9", "0", "0", "0", "5.00"].join("\t"),
    ].join("\n");
    expect(parseStatement(text)).toMatchObject({ format: "deals", trades: [], unmatched: 1 });
  });

  it("returns null for text without a known table, so AI can try", () => {
    expect(parseStatement("Hari ini saya buy gold 0.01 di 2650, profit 5 dolar")).toBeNull();
    expect(parseStatement("Time Deal Symbol Type Direction Profit (no tabs)")).toBeNull();
  });
});
