// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { extractedTradeSchema, toTradeRows } from "./mt5";
import { htmlTableRows, mt5HtmlReportText, parseMt5HtmlReport, readMt5SummaryReport } from "./mt5-html";
import { parseStatement } from "./statement";

const head = (cells: string[]) => `<tr>${cells.map((c) => `<td nowrap>${c}</td>`).join("")}</tr>`;
const POSITION_HEADER = head(["Time", "Position", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "Price", "Commission", "Swap", "Profit"]);

/** Shaped like MT5's ReportHistory html: header block, then Positions, Orders and Deals. */
function report(currency: string, positions: string[]) {
  return `<!DOCTYPE html><html><head><meta charset="utf-16"></head><body><table>
    <tr><th colspan=13><div><b>Trade History Report</b></div></th></tr>
    <tr><th colspan=3 nowrap align=right>Name:</th><th colspan=10 align=left><b>Test Trader</b></th></tr>
    <tr><th colspan=3 nowrap align=right>Account:</th><th colspan=10 align=left><b>135053248 (${currency}, HFMarketsSV-Live Server 3, real, Hedge)</b></th></tr>
    <tr><th colspan=3 nowrap align=right>Company:</th><th colspan=10 align=left><b>HF Markets (SV) Ltd</b></th></tr>
    <tr><td colspan=13><div><b>Positions</b></div></td></tr>
    ${POSITION_HEADER}
    ${positions.join("\n")}
    <tr><td colspan=13><div><b>Orders</b></div></td></tr>
    ${head(["Open Time", "Order", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "State", "", "Comment"])}
    <tr><td>2026.11.20 09:00:00</td><td>9001</td><td>XAUUSD</td><td>sell</td><td>0.02 / 0.02</td><td>2650.50</td><td></td><td></td><td>2026.11.20 09:00:00</td><td>filled</td><td></td><td></td></tr>
    <tr><td colspan=13><div><b>Deals</b></div></td></tr>
    ${head(["Time", "Deal", "Symbol", "Type", "Direction", "Volume", "Price", "Order", "Commission", "Fee", "Swap", "Profit", "Balance", "Comment"])}
    <tr><td>2026.11.20 09:00:00</td><td>8001</td><td>XAUUSD</td><td>sell</td><td>in</td><td>0.02</td><td>2650.50</td><td>9001</td><td>0</td><td>0</td><td>0</td><td>0</td><td>10 000 000</td><td></td></tr>
    <tr><td colspan=13><div><b>Results</b></div></td></tr>
    <tr><td colspan=3>Total Net Profit:</td><td colspan=2><b>-1 100 000.00</b></td></tr>
  </table></body></html>`;
}

const row = (cells: (string | [string, string])[]) =>
  `<tr>${cells.map((c) => (Array.isArray(c) ? `<td ${c[1]}>${c[0]}</td>` : `<td>${c}</td>`)).join("")}</tr>`;

const IDR_ROWS = [
  row(["2026.11.20 09:00:00", "51234567", "XAUUSD", "sell", "0.02", "2 650.50", "2 655.00", "0.00", "2026.11.20 09:30:00", "2 645.30", "0.00", "0.00", "150 000.00"]),
  // MT5 keeps a hidden copy of some cells; it must not shift the columns.
  row(["2026.11.20 10:00:00", "51234568", "XAUUSD", "buy", ["0.10", ""], ["0.99", 'class="hidden"'], "2 650.50", "0.00", "0.00", "2026.11.20 10:20:00", "2 643.00", "-5 000.00", ["x", 'style="display:none"'], "-2 500.00", "-1 250 000.00"]),
];

const utf16 = (text: string) => {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes.set([0xff, 0xfe]);
  for (let i = 0; i < text.length; i++) {
    bytes[2 + i * 2] = text.charCodeAt(i) & 0xff;
    bytes[3 + i * 2] = text.charCodeAt(i) >> 8;
  }
  return bytes;
};

describe("parseMt5HtmlReport", () => {
  it("reads a UTF-16 IDR report: Positions only, hidden cells skipped, rupiah amounts in full", () => {
    const result = parseMt5HtmlReport(utf16(report("IDR", IDR_ROWS)))!;
    expect(result).toMatchObject({ format: "positions", currency: "IDR", accountNumber: "135053248", reportedNet: -1100000 });
    expect(result.trades).toHaveLength(2);
    expect(result.trades[0]).toMatchObject({
      ticket: "51234567", symbol: "XAUUSD", side: "sell", volume: 0.02, open_price: 2650.5, close_price: 2645.3,
      stop_loss: 2655, take_profit: null, profit: 150000, open_time: "2026.11.20 09:00:00", close_time: "2026.11.20 09:30:00",
    });
    expect(result.trades[1]).toMatchObject({ side: "buy", volume: 0.1, profit: -1250000, commission: -5000, swap: -2500 });

    const rows = toTradeRows(result.trades.map((t) => extractedTradeSchema.parse(t)), "broker_report").rows;
    expect(rows.map((r) => r.pnl)).toEqual([150000, -1257500]);
  });

  it("reads a UTF-8 USD report the same way", () => {
    const usd = [row(["2026.11.20 09:00:00", "7001", "EURUSD", "buy", "0.10", "1.08500", "0.00000", "0.00000", "2026.11.20 09:10:00", "1.08600", "-0.70", "0.00", "10.00"])];
    const result = parseMt5HtmlReport(new TextEncoder().encode(report("USD", usd)))!;
    expect(result).toMatchObject({ currency: "USD", trades: [expect.objectContaining({ symbol: "EURUSD", profit: 10, commission: -0.7 })] });
  });

  it("returns null for an html file that is not an MT5 report", () => {
    expect(parseMt5HtmlReport(new TextEncoder().encode("<html><body><p>Hello</p></body></html>"))).toBeNull();
  });

  it("can keep hidden cells when asked", () => {
    const html = "<table><tr><td>a</td><td class='hidden'>b</td><td style='display: none'>c</td><td hidden>d</td></tr></table>";
    expect(htmlTableRows(html)).toEqual([["a"]]);
    expect(htmlTableRows(html, { skipHidden: false })).toEqual([["a", "b", "c", "d"]]);
  });

  it("falls back to every cell when hiding cells would break the table", () => {
    // The header hides "Commission", the rows do not: dropping hidden cells would shift Profit.
    const header = "<tr><td>Time</td><td>Position</td><td>Symbol</td><td>Type</td><td>Volume</td><td>Price</td><td>S / L</td><td>T / P</td><td>Time</td><td>Price</td><td class='hidden'>Commission</td><td>Swap</td><td>Profit</td></tr>";
    const data = "<tr><td>2026.11.20 09:00:00</td><td>1001</td><td>XAUUSD</td><td>buy</td><td>0.01</td><td>2650.50</td><td></td><td></td><td>2026.11.20 09:30:00</td><td>2660.50</td><td>-0.50</td><td>0</td><td>10.00</td></tr>";
    const text = mt5HtmlReportText(`<table><tr><td>Positions</td></tr>${header}${data}</table>`);
    expect(parseStatement(text)?.trades[0]).toMatchObject({ profit: 10, commission: -0.5 });
  });

  it("does not let Orders rows decide which version of the table is read", () => {
    const header = "<tr><td>Time</td><td>Position</td><td>Symbol</td><td>Type</td><td>Volume</td><td>Price</td><td>S / L</td><td>T / P</td><td>Time</td><td>Price</td><td>Commission</td><td>Swap</td><td>Profit</td></tr>";
    const position = "<tr><td>2026.11.20 09:00:00</td><td>1001</td><td>XAUUSD</td><td>buy</td><td>0.01</td><td>2650.50</td><td></td><td></td><td>2026.11.20 09:30:00</td><td>2660.50</td><td>0</td><td>0</td><td class='hidden'>-99.00</td><td>10.00</td></tr>";
    const order = "<tr><td>2026.11.20 09:00:00</td><td>9001</td><td>XAUUSD</td><td>buy</td><td>0.01</td><td>2650.50</td><td></td><td></td><td>2026.11.20 09:00:00</td><td>filled</td><td></td><td>x</td><td class='hidden'>h</td></tr>";
    const html = `<table><tr><td colspan=13>Positions</td></tr>${header}${position}${position.replace("1001", "1002")}<tr><td colspan=13>Orders</td></tr>${order.repeat(5)}</table>`;
    expect(parseStatement(mt5HtmlReportText(html))?.trades.map((t) => t.profit)).toEqual([10, 10]);
  });
});

describe("readMt5SummaryReport", () => {
  // Shaped like the MT5 phone app's "Reports" export: a page script with totals only.
  const page = (report: object) =>
    `<!DOCTYPE html><html><head><title>Reports</title></head><body><div id="app"></div>
     <script type="text/javascript">window.__report = ${JSON.stringify(report)};</script>
     <script type="module">function t(){}</script></body></html>`;

  it("recognises the phone summary and reads its account and totals", () => {
    const html = page({
      account: { name: "Test", currency: "USD", type: "real", broker: "Example Markets Ltd.", account: 5566778, digits: 2 },
      balance: { table: { years: [], total: -1818.73 } },
      longShortTotal: { long: 239, short: 379 },
    });
    expect(readMt5SummaryReport(html)).toEqual({ account: "5566778", currency: "USD", broker: "Example Markets Ltd.", trades: 618, net: -1818.73 });
    // It holds no trade rows, so the statement reader finds nothing.
    expect(parseStatement(mt5HtmlReportText(html))).toBeNull();
  });

  it("ignores ordinary reports and broken scripts", () => {
    expect(readMt5SummaryReport("<table><tr><td>Positions</td></tr></table>")).toBeNull();
    expect(readMt5SummaryReport("<script>window.__report = {broken</script>")).toBeNull();
  });
});
