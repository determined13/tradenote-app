// Turns report files exported from MT5 PC (XLSX, HTML, CSV) into the
// tab-separated text that parseStatement() reads. Pure functions; the browser
// does the file reading.

import { strToU8, unzipSync, zipSync } from "fflate";

/**
 * MT5 PC writes the XML inside its .xlsx files as UTF-16, which most Excel
 * readers reject. Re-encode those parts as UTF-8 and return a standard .xlsx.
 * Files that are already UTF-8 come back unchanged.
 */
export function fixXlsxEncoding(xlsx: Uint8Array): Uint8Array {
  const entries = unzipSync(xlsx);
  let changed = false;
  for (const [name, bytes] of Object.entries(entries)) {
    const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
    if (utf16 && /\.(xml|rels)$/i.test(name)) {
      entries[name] = strToU8(decodeText(bytes).replace(/^﻿/, ""));
      changed = true;
    }
  }
  // Level 0 = store without compressing: the reader unzips it again right away.
  return changed ? zipSync(entries, { level: 0 }) : xlsx;
}

export type Cell = string | number | boolean | Date | null | undefined;

const pad = (n: number) => String(n).padStart(2, "0");

/** Excel dates carry no time zone: read them as the wall-clock time shown in MT5. */
function formatDate(d: Date) {
  return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function cellText(cell: Cell): string {
  if (cell == null) return "";
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? "" : formatDate(cell);
  if (typeof cell === "number") return Number.isFinite(cell) ? String(Number(cell.toFixed(8))) : "";
  // Tabs and line breaks inside a cell would break the table layout.
  return String(cell).replace(/[\t\r\n]+/g, " ").trim();
}

/** Rows of cells → one line per row, cells separated by tabs. */
export function rowsToText(rows: Cell[][]): string {
  return rows
    .map((row) => {
      const cells = row.map(cellText);
      while (cells.length && cells.at(-1) === "") cells.pop();
      return cells.join("\t");
    })
    .join("\n");
}

/** Simple CSV reader: detects , ; or tab, and handles quoted cells. */
export function csvToRows(text: string): string[][] {
  const lines = text.replace(/\r/g, "").split("\n");
  const sample = lines.slice(0, 20).join("\n");
  const delimiter = ["\t", ";", ","].sort((a, b) => sample.split(b).length - sample.split(a).length)[0];
  return lines.map((line) => {
    const cells: string[] = [];
    let current = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else current += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === delimiter) {
        cells.push(current);
        current = "";
      } else current += ch;
    }
    cells.push(current);
    return cells;
  });
}

/** MT5 PC saves HTML reports as UTF-16; other files are UTF-8. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  // UTF-16 without a byte order mark: every other byte is zero for ASCII text.
  if (bytes.length > 4 && bytes[1] === 0 && bytes[3] === 0) return new TextDecoder("utf-16le").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

export type ReportFileKind = "xlsx" | "html" | "csv" | "text";

export function reportFileKind(name: string): ReportFileKind | null {
  const ext = name.toLowerCase().split(".").pop();
  if (ext === "xlsx") return "xlsx";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "csv") return "csv";
  if (ext === "txt" || ext === "tsv") return "text";
  return null;
}
