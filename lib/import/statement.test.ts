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
