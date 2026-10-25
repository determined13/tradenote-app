import { describe, expect, it } from "vitest";
import { csvToRows, decodeText, reportFileKind, rowsToText } from "./report-file";
import { parseStatement } from "./statement";

// Shaped like an MT5 PC "Report → Excel" export: header block, then a Positions table.
const xlsxRows = [
  ["Trade History Report"],
  ["Name:", null, null, "Test Trader"],
  ["Account:", null, null, "5566778 (USD, Broker-Live, real, Hedge)"],
  ["Company:", null, null, "Example Markets Ltd"],
  [],
  ["Positions"],
  ["Time", "Position", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "Price", "Commission", "Swap", "Profit"],
  [new Date(Date.UTC(2026, 9, 22, 8, 15, 2)), 81240001, "XAUUSD", "buy", 0.03, 2661.2, 2655, 2675, new Date(Date.UTC(2026, 9, 22, 10, 2, 48)), 2668.9, -0.21, 0, 23.1],
  ["2026.10.22 11:30:11", "81240077", "EURUSD", "sell", 0.2, 1.0871, 1.089, null, "2026.10.22 11:58:40", 1.08905, -1.4, 0, -39],
  ["Orders"],
];

describe("rowsToText + parseStatement (XLSX)", () => {
  it("reads an MT5 PC Excel export, dates and numbers included", () => {
    const result = parseStatement(rowsToText(xlsxRows))!;
    expect(result).toMatchObject({ format: "positions", accountNumber: "5566778", currency: "USD", broker: "Example Markets" });
    expect(result.trades).toEqual([
      expect.objectContaining({ open_time: "2026.10.22 08:15:02", close_time: "2026.10.22 10:02:48", ticket: "81240001", profit: 23.1 }),
      expect.objectContaining({ symbol: "EURUSD", side: "sell", open_price: 1.0871, close_price: 1.08905, profit: -39, take_profit: null }),
    ]);
  });

  it("keeps cell text on one line and drops floating-point noise", () => {
    expect(rowsToText([["a\tb", 0.1 + 0.2, true, null, null]])).toBe("a b\t0.3\ttrue");
  });
});

describe("csvToRows", () => {
  it("detects the delimiter and handles quotes", () => {
    expect(csvToRows('Time;Symbol;Profit\n2026.10.22 09:15:13;"XAU;USD";"1 692.00"')).toEqual([
      ["Time", "Symbol", "Profit"],
      ["2026.10.22 09:15:13", "XAU;USD", "1 692.00"],
    ]);
    expect(csvToRows('a,"b ""c""",d')).toEqual([["a", 'b "c"', "d"]]);
  });
});

describe("decodeText", () => {
  it("reads UTF-16 MT5 HTML reports and plain UTF-8", () => {
    const utf16 = new Uint8Array([0xff, 0xfe, ...Array.from("<td>", (c) => [c.charCodeAt(0), 0]).flat()]);
    expect(decodeText(utf16)).toBe("<td>");
    expect(decodeText(new TextEncoder().encode("Profit"))).toBe("Profit");
  });
});

describe("reportFileKind", () => {
  it.each([
    ["ReportHistory-5566778.xlsx", "xlsx"],
    ["report.HTML", "html"],
    ["deals.csv", "csv"],
    ["photo.png", null],
  ])("%s → %s", (name, kind) => expect(reportFileKind(name)).toBe(kind));
});

describe("fixXlsxEncoding", () => {
  it("re-encodes UTF-16 XML parts as UTF-8 and leaves other files alone", async () => {
    const { strToU8, unzipSync, zipSync } = await import("fflate");
    const { fixXlsxEncoding } = await import("./report-file");
    const utf16 = (s: string) => new Uint8Array([0xff, 0xfe, ...Array.from(s, (c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8]).flat()]);
    const xlsx = zipSync({ "xl/workbook.xml": utf16('<?xml version="1.0"?><workbook/>'), "xl/media/a.png": new Uint8Array([0xff, 0xfe, 1, 2]) });
    const fixed = unzipSync(fixXlsxEncoding(xlsx));
    expect(new TextDecoder().decode(fixed["xl/workbook.xml"])).toBe('<?xml version="1.0"?><workbook/>');
    expect(Array.from(fixed["xl/media/a.png"])).toEqual([0xff, 0xfe, 1, 2]);
    const plain = zipSync({ "xl/workbook.xml": strToU8("<workbook/>") });
    expect(fixXlsxEncoding(plain)).toBe(plain);
  });
});
