// Reads pasted MT5 / broker statements (tab-separated tables) without AI.
//
// Two table shapes are supported, found by their header row:
// - Positions: one row per closed position (open time, position, symbol, type,
//   volume, open price, S/L, T/P, close time, close price, commission, swap, profit).
// - Deals: separate "in" (open) and "out" (close) rows. Each close is matched to
//   the open it closed: the entry price implied by the close's profit
//   (exit − profit ÷ (volume × contract size)) points at exactly one open deal.
//
// Returns null when no known table is found, so the caller can fall back to AI.

import type { ExtractedTrade } from "./mt5";

export type StatementResult = {
  format: "positions" | "deals";
  trades: ExtractedTrade[];
  /** Closes that could not be matched to an open (opened before the report). */
  unmatched: number;
  /** Account currency printed in the report header, e.g. "USC". */
  currency: string | null;
  /** Account number from the header ("A/C No: 223021903" or "Account: 223021903"). */
  accountNumber: string | null;
  /** Broker name from the header, e.g. "HF Markets". */
  broker: string | null;
};

function readHeader(text: string, lines: string[]) {
  const currency =
    text.match(/Currency:\s*([A-Z]{3})\b/)?.[1] ?? text.match(/Account:\s*\d+\s*\(\s*([A-Z]{3})\b/)?.[1] ?? null;
  const accountNumber = text.match(/(?:A\/C No|Account(?: No)?|Login)[.:]?\s*:?\s*(\d{4,})/i)?.[1] ?? null;
  const company = text.match(/Company:\s*([^\t\n]+)/)?.[1];
  const firstLine = lines.find((l) => l.trim())?.trim() ?? "";
  const brokerRaw = company ?? (/(Ltd|Limited|Markets|LLC|Inc|Group|Capital|FX)\b/i.test(firstLine) && !firstLine.includes("\t") ? firstLine : null);
  const broker = brokerRaw
    ? brokerRaw.replace(/\(.*?\)/g, "").replace(/\b(Ltd|Limited|LLC|Inc|Pty|Group)\b\.?/gi, "").replace(/\s+/g, " ").trim() || null
    : null;
  return { currency, accountNumber, broker };
}

type Side = "buy" | "sell";

/** "1 692.00", "-43.56", "0.01 / 0.01" → number. */
function num(cell: string | undefined): number {
  if (!cell) return NaN;
  const first = cell.split("/")[0].replace(/[\s ]/g, "");
  return first && /^-?\d+(\.\d+)?$/.test(first) ? Number(first) : NaN;
}

const cellsOf = (line: string) => line.split("\t").map((c) => c.trim());
const isTime = (s: string | undefined) => !!s && /^\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2} \d{1,2}:\d{2}/.test(s);

/** Column positions by header name. `nth` picks a repeated name (second Time / Price). */
function columnFinder(header: string[]) {
  const lower = header.map((h) => h.toLowerCase().replace(/\s+/g, " "));
  return (names: string[], nth = 0) => {
    let seen = 0;
    for (let i = 0; i < lower.length; i++) {
      if (names.includes(lower[i])) {
        if (seen === nth) return i;
        seen++;
      }
    }
    return -1;
  };
}

function findHeader(lines: string[], test: (cells: string[]) => boolean) {
  const index = lines.findIndex((line) => line.includes("\t") && test(cellsOf(line).map((c) => c.toLowerCase())));
  return index;
}

function rowsAfter(lines: string[], headerIndex: number) {
  const rows: string[][] = [];
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const cells = cellsOf(lines[i]);
    if (!isTime(cells[0])) {
      // The table ends at the first non-data line after some data rows.
      if (rows.length && lines[i].trim() && !lines[i].includes("\t")) break;
      continue;
    }
    rows.push(cells);
  }
  return rows;
}

export type CloseReason = "stop-out" | "sl" | "tp";

/** MT5 deal comments: "[so 17.04%/…]" stop-out, "[sl 4052.04]" stop loss, "[tp 4421.82]" take profit. */
export function closeReason(comment: string | undefined): CloseReason | null {
  const code = comment?.trim().match(/^\[(so|sl|tp)\b/i)?.[1]?.toLowerCase();
  return code === "so" ? "stop-out" : code === "sl" ? "sl" : code === "tp" ? "tp" : null;
}

/** Close reasons from a Deals table, keyed by "symbol|time|price" and "symbol|time". */
function closeReasonsFromDeals(lines: string[], headerIndex: number) {
  const col = columnFinder(cellsOf(lines[headerIndex]));
  const c = {
    time: col(["time", "open time"]),
    symbol: col(["symbol", "item"]),
    entry: col(["entry", "direction"]),
    price: col(["price"]),
    comment: col(["comment"]),
  };
  const reasons = new Map<string, CloseReason>();
  if (c.comment < 0) return reasons;
  for (const r of rowsAfter(lines, headerIndex)) {
    const entry = (r[c.entry] ?? "").toLowerCase();
    if (entry !== "out" && entry !== "out by") continue;
    const reason = closeReason(r[c.comment]);
    if (!reason) continue;
    reasons.set(`${r[c.symbol]}|${r[c.time]}|${num(r[c.price])}`, reason);
    reasons.set(`${r[c.symbol]}|${r[c.time]}`, reason);
  }
  return reasons;
}

function parsePositions(lines: string[], headerIndex: number, reasons = new Map<string, CloseReason>()): ExtractedTrade[] {
  const col = columnFinder(cellsOf(lines[headerIndex]));
  const c = {
    openTime: col(["time", "open time"]),
    ticket: col(["position", "ticket"]),
    symbol: col(["symbol", "item"]),
    type: col(["type"]),
    volume: col(["volume", "size"]),
    openPrice: col(["price"]),
    sl: col(["s / l", "s/l", "sl"]),
    tp: col(["t / p", "t/p", "tp"]),
    closeTime: col(["time", "close time"], 1),
    closePrice: col(["price"], 1),
    commission: col(["commission"]),
    swap: col(["swap"]),
    profit: col(["profit"]),
  };
  const trades: ExtractedTrade[] = [];
  for (const r of rowsAfter(lines, headerIndex)) {
    const type = r[c.type]?.toLowerCase();
    if (type !== "buy" && type !== "sell") continue;
    const trade = {
      symbol: r[c.symbol],
      side: type as Side,
      volume: num(r[c.volume]),
      open_price: num(r[c.openPrice]),
      close_price: num(r[c.closePrice]),
      open_time: r[c.openTime] ?? null,
      close_time: r[c.closeTime] ?? null,
      profit: num(r[c.profit]),
      swap: num(r[c.swap]) || 0,
      commission: num(r[c.commission]) || 0,
      ticket: r[c.ticket] || null,
      stop_loss: num(r[c.sl]) || null,
      take_profit: num(r[c.tp]) || null,
      close_reason:
        reasons.get(`${r[c.symbol]}|${r[c.closeTime]}|${num(r[c.closePrice])}`) ??
        reasons.get(`${r[c.symbol]}|${r[c.closeTime]}`) ??
        null,
    };
    if (trade.symbol && trade.volume > 0 && trade.open_price > 0 && trade.close_price > 0 && Number.isFinite(trade.profit)) {
      trades.push(trade);
    }
  }
  return trades;
}

type Deal = {
  time: string;
  ticket: string | null;
  symbol: string;
  side: Side;
  volume: number;
  price: number;
  entry: string;
  commission: number;
  swap: number;
  profit: number;
  comment: string;
};

// Contract sizes tried when matching closes to opens: metals/oil, forex, crypto/indices, silver.
const CONTRACT_SIZES = [100, 100_000, 1, 10, 1_000, 5_000, 0.1, 0.01];

function parseDeals(lines: string[], headerIndex: number): { trades: ExtractedTrade[]; unmatched: number } {
  const col = columnFinder(cellsOf(lines[headerIndex]));
  const c = {
    time: col(["time", "open time"]),
    ticket: col(["deal", "ticket"]),
    symbol: col(["symbol", "item"]),
    type: col(["type"]),
    entry: col(["entry", "direction"]),
    volume: col(["volume", "size"]),
    price: col(["price"]),
    commission: col(["commission"]),
    swap: col(["swap"]),
    profit: col(["profit"]),
    comment: col(["comment"]),
  };

  const deals: Deal[] = [];
  for (const r of rowsAfter(lines, headerIndex)) {
    const side = r[c.type]?.toLowerCase();
    if (side !== "buy" && side !== "sell") continue; // balance, credit, ...
    deals.push({
      time: r[c.time],
      ticket: r[c.ticket] || null,
      symbol: r[c.symbol],
      side,
      volume: num(r[c.volume]),
      price: num(r[c.price]),
      entry: (r[c.entry] ?? "").toLowerCase(),
      commission: num(r[c.commission]) || 0,
      swap: num(r[c.swap]) || 0,
      profit: num(r[c.profit]) || 0,
      comment: c.comment >= 0 ? (r[c.comment] ?? "") : "",
    });
  }

  const open: (Deal & { left: number })[] = [];
  const contractBySymbol = new Map<string, number>();
  const trades: ExtractedTrade[] = [];
  let unmatched = 0;

  for (const deal of deals) {
    if (!(deal.volume > 0 && deal.price > 0) || !deal.symbol) continue;
    if (deal.entry === "in") {
      open.push({ ...deal, left: deal.volume });
      continue;
    }
    if (deal.entry !== "out") continue; // in/out reversals are not supported

    // A close (out) of side X closes a position of the other side.
    const candidates = open.filter(
      (o) => o.symbol === deal.symbol && o.side !== deal.side && o.left >= deal.volume - 1e-9 && o.time <= deal.time,
    );
    if (!candidates.length) {
      unmatched++;
      continue;
    }

    // Find the open whose price matches the entry implied by this close's profit.
    const sizes = contractBySymbol.has(deal.symbol) ? [contractBySymbol.get(deal.symbol)!] : CONTRACT_SIZES;
    let best: { open: (typeof candidates)[number]; size: number; error: number } | null = null;
    for (const size of sizes) {
      // Long closed by a sell: profit = (exit − entry) × volume × size.
      const direction = deal.side === "sell" ? 1 : -1;
      const impliedEntry = deal.price - (direction * deal.profit) / (deal.volume * size);
      const tolerance = 0.011 / (deal.volume * size) + deal.price * 1e-7;
      for (const candidate of candidates) {
        const error = Math.abs(candidate.price - impliedEntry);
        if (error <= tolerance && (!best || error < best.error)) best = { open: candidate, size, error };
      }
    }
    // No exact match (for example profit converted from another currency): oldest open of that size.
    const match = best?.open ?? candidates.find((o) => Math.abs(o.volume - deal.volume) < 1e-9) ?? candidates[0];
    if (best) contractBySymbol.set(deal.symbol, best.size);

    match.left -= deal.volume;
    if (match.left <= 1e-9) open.splice(open.indexOf(match), 1);

    trades.push({
      symbol: deal.symbol,
      side: match.side,
      volume: deal.volume,
      open_price: match.price,
      close_price: deal.price,
      open_time: match.time,
      close_time: deal.time,
      profit: deal.profit,
      swap: deal.swap + (match.left <= 1e-9 ? match.swap : 0),
      commission: deal.commission + match.commission * (deal.volume / match.volume),
      // The close deal's ticket is unique per closed (part of a) position.
      ticket: deal.ticket,
      stop_loss: null,
      take_profit: null,
      close_reason: closeReason(deal.comment),
    });
  }

  return { trades, unmatched };
}

export function parseStatement(text: string): StatementResult | null {
  const lines = text.replace(/\r/g, "").split("\n");
  const header = readHeader(text, lines);

  const positionsHeader = findHeader(
    lines,
    (h) => h.includes("position") && h.includes("profit") && h.filter((x) => x === "price").length >= 2,
  );
  const dealsHeader = findHeader(
    lines,
    (h) => (h.includes("entry") || h.includes("direction")) && h.includes("profit") && (h.includes("symbol") || h.includes("item")),
  );

  if (positionsHeader >= 0) {
    // Positions have no comment column; stop-outs are marked on the closing deals.
    const reasons = dealsHeader >= 0 ? closeReasonsFromDeals(lines, dealsHeader) : undefined;
    const trades = parsePositions(lines, positionsHeader, reasons);
    if (trades.length) return { format: "positions", trades, unmatched: 0, ...header };
  }

  if (dealsHeader >= 0) {
    const { trades, unmatched } = parseDeals(lines, dealsHeader);
    if (trades.length || unmatched) return { format: "deals", trades, unmatched, ...header };
  }

  return null;
}
