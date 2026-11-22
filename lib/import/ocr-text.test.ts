import { describe, expect, it } from "vitest";
import { extractedTradeSchema, toTradeRows } from "./mt5";
import { parseMt5OcrText } from "./ocr-text";

describe("parseMt5OcrText", () => {
  it("reads collapsed History rows: symbol, side, lot, prices, time and profit", () => {
    const { trades, invalid } = parseMt5OcrText(`
      History
      Profit: -3.10   Balance: 1 204.55
      XAUUSD, sell 0.02                 -10.40
      2650.50 → 2645.30    2024.11.05 14:23:11
      EURUSD, buy 0.10                   7.30
      1.08710 -> 1.08783   2024.11.05 15:01:09
    `);
    expect(invalid).toBe(0);
    expect(trades).toEqual([
      expect.objectContaining({ symbol: "XAUUSD", side: "sell", volume: 0.02, open_price: 2650.5, close_price: 2645.3, close_time: "2024.11.05 14:23:11", open_time: null, profit: 10.4, stop_loss: null, ticket: null }),
      expect.objectContaining({ symbol: "EURUSD", side: "buy", volume: 0.1, open_price: 1.0871, close_price: 1.08783, profit: 7.3 }),
    ]);
  });

  it("takes the profit sign from the price move, because OCR loses the minus sign", () => {
    // Sell that closed higher is a loss even when the "-" was not read; buy that closed lower too.
    const { trades } = parseMt5OcrText("XAUUSDc, sell 0.11 291.50\n4001.00 — 4030.14 2026.10.22 21:58:47\nGBPUSD, buy 0.05\n8.20\n1.3000 1.2990 2026.10.22 22:00");
    expect(trades.map((t) => t.profit)).toEqual([-291.5, -8.2]);
    expect(trades[1].close_time).toBe("2026.10.22 22:00:00");
  });

  it("reads an expanded row: S/L, T/P, swap, open time and the ID", () => {
    const { trades } = parseMt5OcrText(`
      #XMRUSD, buy 1.5 +120.75
      160.10 → 168.15 2026.10.09 09:00:10
      S/L: 158.00   Swap: -0.42
      T/P: -        Commission: -1.20
      Open: 2026.10.09 08:00:03
      #51234567
    `);
    expect(trades[0]).toMatchObject({
      symbol: "#XMRUSD", open_time: "2026.10.09 08:00:03", close_time: "2026.10.09 09:00:10",
      stop_loss: 158, take_profit: 0, swap: -0.42, commission: -1.2, ticket: "51234567", ticket_kind: null, profit: 120.75,
    });
  });

  it("counts a row it cannot finish and skips non-trade lines", () => {
    const { trades, invalid } = parseMt5OcrText("Balance 500.00 2026.10.01 10:00:00\nXAUUSD, buy 0.01 5.00\nunreadable smudge\nDeposit 100.00");
    expect(trades).toEqual([]);
    expect(invalid).toBe(1);
  });

  it("produces trades the importer accepts", () => {
    const { trades } = parseMt5OcrText("XAUUSD, sell 0.02 -10.40\n2650.50 → 2645.30 2024.11.05 14:23:11");
    const valid = trades.map((t) => extractedTradeSchema.parse(t));
    const { rows, rejected } = toTradeRows(valid, "screenshot");
    expect(rejected).toEqual([]);
    expect(rows[0]).toMatchObject({ symbol: "XAUUSD", direction: "short", quantity: 0.02, pnl: 10.4, tags: ["sl-unknown"] });
  });

  it("survives common OCR damage: thousands commas, an arrow read as a digit, a missed next row", () => {
    const { trades, invalid } = parseMt5OcrText([
      "BTCUSD, buy 0.50 1,207.50",
      "64000.10 9 66415.10 2026.10.24 10:00:10",
      "US30.cash, sell 1 55.00",
      "39000.5 0 38945.5 2026.10.24 11:00:00",
      // The next position's head was garbled; its lines must not change the trade above.
      "XAUU5D; se11 O.02 3.00",
      "2650.50 > 2649.00 2026.10.24 12:30:00",
    ].join("\n"));
    expect(invalid).toBe(0);
    expect(trades.map((t) => [t.symbol, t.open_price, t.close_price, t.close_time, t.open_time, t.profit])).toEqual([
      ["BTCUSD", 64000.1, 66415.1, "2026.10.24 10:00:10", null, 1207.5],
      ["US30.cash", 39000.5, 38945.5, "2026.10.24 11:00:00", null, 55],
    ]);
  });

  it("ignores pending orders and rejects an impossible price pair", () => {
    const { trades, invalid } = parseMt5OcrText("EURUSD, buy limit 0.10\n1.08000 2026.10.24 09:00:00\nXAUUSD, buy 0.01 5.00\n2650.50 → 26.45 2026.10.24 09:30:00");
    expect(trades).toEqual([]);
    expect(invalid).toBe(1);
  });

  it("reads Rupiah accounts: spaces, dots or commas as thousands, never cut to hundreds", () => {
    const { trades, invalid } = parseMt5OcrText([
      "XAUUSD, sell 0.02              -250.000",
      "2645.30 → 2650.50 2026.11.20 09:00:00",
      "XAUUSD, buy 0.10                 2 450 000",
      "2650.50 → 2665.80 2026.11.20 10:00:00",
      "EURUSD, buy 0.01               150,000.00",
      "1.08500 → 1.09500 2026.11.20 11:00:00",
      "GBPUSD, sell 0.05",
      "-8 000",
      "1.30000 1.30010 2026.11.20 12:00:00",
      "S/L: 1.30500   Swap: -1 500",
    ].join("\n"), "IDR");
    expect(invalid).toBe(0);
    expect(trades.map((t) => [t.symbol, t.open_price, t.close_price, t.profit])).toEqual([
      ["XAUUSD", 2645.3, 2650.5, -250000],
      ["XAUUSD", 2650.5, 2665.8, 2450000],
      ["EURUSD", 1.085, 1.095, 150000],
      ["GBPUSD", 1.3, 1.3001, -8000],
    ]);
    expect(trades[3]).toMatchObject({ stop_loss: 1.305, swap: -1500 });
  });

  it("does not take a Rupiah-style amount for dollars", () => {
    // In a dollar account "250.000" is not a valid MT5 amount (two decimals), so the row is not guessed.
    const { trades } = parseMt5OcrText("XAUUSD, sell 0.02 -10.40\n2650.50 → 2645.30 2026.11.20 09:00:00", "USD");
    expect(trades[0].profit).toBe(10.4);
  });

  it("does not take a position ID that lost its # for a Rupiah profit", () => {
    const { trades } = parseMt5OcrText("XAUUSD, sell 0.02\n2650.50 → 2645.30 2024.11.05 14:23:11\n51234567\n150 000", "IDR");
    expect(trades[0].profit).toBe(150000);
  });
});
