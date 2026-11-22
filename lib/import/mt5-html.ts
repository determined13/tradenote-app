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
  const html = decodeText(bytes);
  const read = (skipHidden: boolean) => parseStatement(rowsToText(htmlTableRows(html, { skipHidden })));
  const visible = read(true);
  if (visible?.trades.length) return visible;
  return read(false) ?? visible;
}
