// Reads an MT5 History report saved as .html (MT5 for PC, or exported from the
// MT5 phone app) entirely in the browser: no upload, no AI, no API key.
//
// Steps: decode the bytes (MT5 writes UTF-16 with a byte order mark), read the
// tables with DOMParser, drop cells MT5 hides, then hand the rows to the shared
// statement parser, which prefers the Positions table over Orders and Deals so
// trades are never counted twice, reads the account currency from the header
// ("Currency: IDR" or "Account: 123 (USD, ...)") and strips MT5's space
// thousands separators ("-1 250 000.00" → -1250000).

import { decodeText, rowsToText, type Cell } from "./report-file";
import { parseStatement, type StatementResult } from "./statement";

/** A cell MT5 keeps in the file but does not show. */
function isHidden(cell: Element): boolean {
  if (cell.hasAttribute("hidden")) return true;
  if (/(^|\s)hidden(\s|$)/i.test(cell.getAttribute("class") ?? "")) return true;
  return /display\s*:\s*none/i.test(cell.getAttribute("style") ?? "");
}

/** Table rows as cell text, expanding colspan so columns stay aligned. */
export function htmlTableRows(html: string, { skipHidden = true } = {}): Cell[][] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return Array.from(doc.querySelectorAll("tr"), (tr) =>
    Array.from(tr.querySelectorAll("th, td")).flatMap((cell) => {
      if (skipHidden && isHidden(cell)) return [];
      const span = Math.max(1, Number((cell as HTMLTableCellElement).colSpan) || 1);
      return [cell.textContent?.replace(/\s+/g, " ").trim() ?? "", ...Array<string>(span - 1).fill("")];
    }),
  );
}

/**
 * The trades of an MT5 .html report, or null when the file holds no MT5
 * Positions or Deals table. Hidden cells are dropped first; if that leaves no
 * readable table (a report whose header and rows hide different cells), the
 * file is read again with every cell.
 */
export function parseMt5HtmlReport(bytes: Uint8Array): StatementResult | null {
  const text = mt5HtmlReportText(decodeText(bytes));
  return parseStatement(text);
}

/** A trade row starts with its date-time, like "2026.11.20 09:00:00". */
const TRADE_ROW = /^\d{4}[.\-/]\d{2}[.\-/]\d{2}/;

/**
 * How well trade rows line up with their header: the share of rows under a
 * Positions or Deals header, up to the next section, that start with a
 * date-time and have exactly as many cells as that header.
 */
function alignment(rows: Cell[][]): number {
  const isHeader = (row: Cell[]) => {
    const cells = row.map((c) => String(c ?? "").trim().toLowerCase());
    return cells.includes("profit") && (cells.includes("position") || cells.includes("deal"));
  };
  let matched = 0;
  let total = 0;
  for (let i = 0; i < rows.length; i++) {
    if (!isHeader(rows[i])) continue;
    const width = rows[i].length;
    for (let j = i + 1; j < rows.length && !isHeader(rows[j]); j++) {
      const first = String(rows[j][0] ?? "").trim();
      // A section title (Orders, Results, ...) ends the table.
      if (rows[j].filter((c) => String(c ?? "").trim()).length === 1 && !TRADE_ROW.test(first)) break;
      if (!TRADE_ROW.test(first)) continue;
      total++;
      if (rows[j].length === width) matched++;
    }
  }
  return total ? matched / total : 0;
}

/**
 * The report's tables as tab-separated text for the statement parser. Hidden
 * cells are dropped, unless keeping them lines the trade rows up with their
 * header better (a report that hides a header cell but not the data cell, or
 * the reverse), so columns never shift silently. A variant that reads trades
 * always beats one that reads none.
 */
export function mt5HtmlReportText(html: string): string {
  const visibleRows = htmlTableRows(html, { skipHidden: true });
  const allRows = htmlTableRows(html, { skipHidden: false });
  const variants = [
    { text: rowsToText(visibleRows), score: alignment(visibleRows) },
    { text: rowsToText(allRows), score: alignment(allRows) },
  ].map((v) => ({ ...v, trades: parseStatement(v.text)?.trades.length ?? -1 }));
  const [visible, all] = variants;
  const preferred = all.score > visible.score ? all : visible;
  const other = preferred === all ? visible : all;
  return preferred.trades > 0 || other.trades <= 0 ? preferred.text : other.text;
}
