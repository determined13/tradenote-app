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
  /** Deals of a kind not rebuilt yet (netting reversals "in/out"). */
  unsupported: number;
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
      // An empty S/L cell means no stop loss (0); without the column it is unknown (null).
      stop_loss: c.sl >= 0 ? num(r[c.sl]) || 0 : null,
      take_profit: num(r[c.tp]) || null,
      close_reason:
        reasons.get(`${r[c.symbol]}|${r[c.closeTime]}|${num(r[c.closePrice])}`) ??
        reasons.get(`${r[c.symbol]}|${r[c.closeTime]}`) ??
        null,
      image: null,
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
  /** The order that created the deal. For an opening deal this is the position ID. */
  order: string | null;
  symbol: string;
  side: Side;
  volume: number;
  price: number;
  entry: "in" | "out" | "reversal" | "other";
  /** Commission + fee (both are costs). */
  costs: number;
  swap: number;
  profit: number;
  comment: string;
};

type OpenDeal = Deal & { left: number; positionId: string | null };

/** A position rebuilt from its deals; partial closes are merged, like the Positions table. */
type Rebuilt = {
  symbol: string;
  side: Side;
  volume: number;
  openValue: number; // Σ open price × volume
  closeValue: number; // Σ close price × volume
  openTime: string;
  closeTime: string;
  profit: number;
  swap: number;
  costs: number;
  ticket: string | null;
  reason: CloseReason | null;
};

// Contract sizes tried when matching closes to opens: metals/oil, forex, crypto/indices, silver.
const CONTRACT_SIZES = [100, 100_000, 1, 10, 1_000, 5_000, 0.1, 0.01];

function entryKind(value: string | undefined): Deal["entry"] {
  const v = (value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (v === "in") return "in";
  if (v === "out" || v === "out by") return "out"; // "out by" = close by an opposite position
  if (v === "in/out" || v === "inout" || v === "in out") return "reversal";
  return "other";
}

function parseDeals(lines: string[], headerIndex: number): { trades: ExtractedTrade[]; unmatched: number; unsupported: number } {
  const col = columnFinder(cellsOf(lines[headerIndex]));
  const c = {
    time: col(["time", "open time"]),
    ticket: col(["deal", "ticket"]),
    order: col(["order"]),
    symbol: col(["symbol", "item"]),
    type: col(["type"]),
    entry: col(["entry", "direction"]),
    volume: col(["volume", "size"]),
    price: col(["price"]),
    commission: col(["commission"]),
    fee: col(["fee"]),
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
      order: c.order >= 0 ? r[c.order] || null : null,
      symbol: r[c.symbol],
      side,
      volume: num(r[c.volume]),
      price: num(r[c.price]),
      entry: entryKind(r[c.entry]),
      costs: (num(r[c.commission]) || 0) + (c.fee >= 0 ? num(r[c.fee]) || 0 : 0),
      swap: num(r[c.swap]) || 0,
      profit: num(r[c.profit]) || 0,
      comment: c.comment >= 0 ? (r[c.comment] ?? "") : "",
    });
  }

  const open: OpenDeal[] = [];
  const contractBySymbol = new Map<string, number>();
  const rebuilt = new Map<string, Rebuilt>();
  let unmatched = 0;
  let unsupported = 0;

  for (const deal of deals) {
    if (!(deal.volume > 0 && deal.price > 0) || !deal.symbol) continue;
    if (deal.entry === "in") {
      open.push({ ...deal, left: deal.volume, positionId: deal.order ?? deal.ticket });
      continue;
    }
    if (deal.entry === "reversal") {
      unsupported++; // a netting reversal closes and opens in one deal; not rebuilt
      continue;
    }
    if (deal.entry !== "out") continue;

    // A close of side X closes positions of the other side, opened before it.
    const candidates = open.filter((o) => o.symbol === deal.symbol && o.side !== deal.side && o.left > 1e-9 && o.time <= deal.time);
    const whole = candidates.filter((o) => o.left >= deal.volume - 1e-9);

    let parts: { open: OpenDeal; volume: number }[];
    if (whole.length) {
      // Find the open whose price matches the entry implied by this close's profit.
      const sizes = contractBySymbol.has(deal.symbol) ? [contractBySymbol.get(deal.symbol)!] : CONTRACT_SIZES;
      let best: { open: OpenDeal; size: number; error: number } | null = null;
      for (const size of sizes) {
        // Long closed by a sell: profit = (exit − entry) × volume × size.
        const direction = deal.side === "sell" ? 1 : -1;
        const impliedEntry = deal.price - (direction * deal.profit) / (deal.volume * size);
        const tolerance = 0.011 / (deal.volume * size) + deal.price * 1e-7;
        for (const candidate of whole) {
          const error = Math.abs(candidate.price - impliedEntry);
          if (error <= tolerance && (!best || error < best.error)) best = { open: candidate, size, error };
        }
      }
      if (best) contractBySymbol.set(deal.symbol, best.size);
      // No exact match (for example profit converted from another currency): oldest open of that size.
      const match = best?.open ?? whole.find((o) => Math.abs(o.volume - deal.volume) < 1e-9) ?? whole[0];
      parts = [{ open: match, volume: deal.volume }];
    } else {
      // Netting: one close for several opens (0.1 + 0.1 opened, 0.2 closed). Oldest first.
      const available = candidates.reduce((s, o) => s + o.left, 0);
      if (available < deal.volume - 1e-9) {
        unmatched++;
        continue;
      }
      parts = [];
      let need = deal.volume;
      for (const o of candidates) {
        const take = Math.min(o.left, need);
        parts.push({ open: o, volume: take });
        need -= take;
        if (need <= 1e-9) break;
      }
    }

    // One rebuilt position per opening position (the first one for a netting close).
    const first = parts[0].open;
    const key = first.positionId ?? `${first.symbol}|${first.time}|${first.price}`;
    const row: Rebuilt = rebuilt.get(key) ?? {
      symbol: deal.symbol,
      side: first.side,
      volume: 0,
      openValue: 0,
      closeValue: 0,
      openTime: first.time,
      closeTime: deal.time,
      profit: 0,
      swap: 0,
      costs: 0,
      ticket: first.positionId,
      reason: null,
    };
    for (const part of parts) {
      const share = part.volume / part.open.volume;
      row.openValue += part.open.price * part.volume;
      row.costs += part.open.costs * share;
      row.swap += part.open.swap * share;
      if (part.open.time < row.openTime) row.openTime = part.open.time;
      part.open.left -= part.volume;
      if (part.open.left <= 1e-9) open.splice(open.indexOf(part.open), 1);
    }
    row.volume += deal.volume;
    row.closeValue += deal.price * deal.volume;
    if (deal.time > row.closeTime) row.closeTime = deal.time;
    row.profit += deal.profit;
    row.swap += deal.swap;
    row.costs += deal.costs;
    const reason = closeReason(deal.comment);
    if (reason && row.reason !== "stop-out") row.reason = reason;
    rebuilt.set(key, row);
  }

  const round = (n: number, digits: number) => Number(n.toFixed(digits));
  const trades = [...rebuilt.values()].map((r) => ({
    symbol: r.symbol,
    side: r.side,
    volume: round(r.volume, 8),
    open_price: round(r.openValue / r.volume, 8),
    close_price: round(r.closeValue / r.volume, 8),
    open_time: r.openTime,
    close_time: r.closeTime,
    profit: round(r.profit, 2),
    swap: round(r.swap, 2),
    commission: round(r.costs, 2),
    // Same identity as the Positions table: the position ID (its opening order).
    ticket: r.ticket,
    // Deals do not show stop losses: unknown, not "none".
    stop_loss: null,
    take_profit: null,
    close_reason: r.reason,
    image: null,
  }));
  return { trades, unmatched, unsupported };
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
    if (trades.length) return { format: "positions", trades, unmatched: 0, unsupported: 0, ...header };
  }

  if (dealsHeader >= 0) {
    const { trades, unmatched, unsupported } = parseDeals(lines, dealsHeader);
    if (trades.length || unmatched || unsupported) return { format: "deals", trades, unmatched, unsupported, ...header };
  }

  return null;
}

/** What the user should know about rows the parser skipped or could not fully read. */
export function statementNote(statement: StatementResult): string | null {
  const notes: string[] = [];
  if (statement.unmatched) {
    notes.push(`${statement.unmatched} penutupan posisi dilewati karena posisi pembukanya tidak ada di laporan ini (dibuka sebelum periode laporan).`);
  }
  if (statement.unsupported) {
    notes.push(`${statement.unsupported} deal "in/out" (pembalikan posisi di akun netting) belum bisa dibaca dan dilewati, jadi total P&L bisa sedikit beda dari laporan.`);
  }
  if (statement.format === "deals" && statement.trades.length) {
    notes.push("Laporan Deals tidak menampilkan stop loss, jadi trade ini tidak dinilai soal SL. Pakai laporan Positions kalau ingin SL ikut dicek.");
  }
  return notes.length ? notes.join(" ") : null;
}
