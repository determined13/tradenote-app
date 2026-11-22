import { beforeEach, describe, expect, it, vi } from "vitest";

const generateJSON = vi.hoisted(() => vi.fn());
vi.mock("@/lib/groq", async (original) => ({ ...(await original<typeof import("@/lib/groq")>()), generateJSON }));

import { extractFromReport, extractFromScreenshots } from "./extract";
import { toTradeRows } from "./mt5";

const image = [{ mimeType: "image/png", base64: "QUJD" }];
const row = (over: Record<string, unknown>) => ({
  symbol: "XAUUSD", side: "sell", volume: "0.02", open_price: 2650.5, close_price: 2645.3,
  open_time: null, close_time: "2026-11-20 09:00:00", swap: null, commission: null, ticket: null,
  ticket_kind: null, stop_loss: null, take_profit: null, image: 1, ...over,
});

describe("extractFromScreenshots with an account currency", () => {
  beforeEach(() => generateJSON.mockReset());

  it("tells the AI about Rupiah amounts and keeps every thousand", async () => {
    generateJSON.mockResolvedValueOnce({
      trades: [row({ profit: "-250.000" }), row({ profit: "2 450 000", side: "buy" }), row({ profit: "150,000.00", swap: "-1.500" })],
      account_currency: "USD", // the user's pick wins
    });
    const result = await extractFromScreenshots(image, "IDR");

    const prompt = generateJSON.mock.calls[0][0] as string;
    expect(prompt).toContain("PENTING UNTUK MATA UANG IDR");
    expect(prompt).toContain("BUKAN 150");
    expect(result.trades.map((t) => t.profit)).toEqual([-250000, 2450000, 150000]);
    expect(result.trades[2].swap).toBe(-1500);
    expect(result.trades[0].volume).toBe(0.02);
    expect(result.detected.currency).toBe("IDR");
    expect(toTradeRows(result.trades, "screenshot").rows.map((r) => r.pnl)).toEqual([-250000, 2450000, 148500]);
  });

  it("reads dollar amounts with decimals and does not add Rupiah rules", async () => {
    generateJSON.mockResolvedValueOnce({ trades: [row({ profit: "-10.40" }), row({ profit: 6 })] });
    const result = await extractFromScreenshots(image, "USD");
    expect(generateJSON.mock.calls[0][0]).not.toContain("IDR");
    expect(result.trades.map((t) => t.profit)).toEqual([-10.4, 6]);
    expect(result.detected.currency).toBe("USD");
  });

  it("reads a pasted Rupiah report in the currency the report shows", async () => {
    generateJSON.mockResolvedValueOnce({ trades: [row({ profit: "150.000" }), row({ profit: "-2.450.000" })], account_currency: "IDR" });
    const result = await extractFromReport("Profit: 150.000 ...");
    expect(result.trades.map((t) => t.profit)).toEqual([150000, -2450000]);
    generateJSON.mockResolvedValueOnce({ trades: [row({ profit: "1,207.50" })], account_currency: "USD" });
    expect((await extractFromReport("Profit: 1,207.50 ...")).trades[0].profit).toBe(1207.5);
  });
});
