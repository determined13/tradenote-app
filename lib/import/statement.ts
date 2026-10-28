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

import { parseMt5Time, type ClosedDeal, type ExtractedTrade } from "./mt5";

export type ReportedTotalKind = "net" | "gross" | "unknown";

export type StatementResult = {
  format: "positions" | "deals";
  trades: ExtractedTrade[];
  /** Closes that could not be matched to an open (opened before the report). */
  unmatched: number;
  /** Deals of a kind not rebuilt yet (netting reversals "in/out"). */
  unsupported: number;
  /** Recognized trading rows that contained invalid values. */
  invalid: number;
  /** Account currency printed in the report header, e.g. "USC". */
  currency: string | null;
  /** Account number from the header ("A/C No: 223021903" or "Account: 223021903"). */
  accountNumber: string | null;
  /** Broker name from the header, e.g. "HF Markets". */
  broker: string | null;
  /** Result the report prints: "Total Net Profit:" (MT5 PC) or "Closed P/L:" (daily statements). */
  reportedNet: number | null;
  reportedTotalKind: ReportedTotalKind;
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
  return { currency, accountNumber, broker, ...readReportedNet(lines) };
}

/** The total a report prints for its closed trades, used to check nothing was missed. */
function readReportedNet(lines: string[]): { reportedNet: number | null; reportedTotalKind: ReportedTotalKind } {
  for (const line of lines) {
    const match = line.match(/(?:^|\t)\s*(Total Net Profit|Total Gross Profit|Closed (?:Trade )?P\/L)\s*:\s*(.*)$/i);
    if (!match) continue;
    // The value is the next cell; pasted text may use spaces instead of tabs.
    const value = match[2].split("\t").map((c) => c.trim()).find(Boolean)?.match(/^-?\d[\d\s\u00a0]*(?:\.\d+)?/)?.[0];
    const n = num(value);
    if (Number.isFinite(n)) return {
      reportedNet: n,
      reportedTotalKind: /^Total Net Profit$/i.test(match[1]) ? "net" : /^Total Gross Profit$/i.test(match[1]) ? "gross" : "unknown",
    };
  }
  return { reportedNet: null, reportedTotalKind: "unknown" };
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
  const typeColumn = columnFinder(cellsOf(lines[headerIndex]))(["type"]);
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const cells = cellsOf(lines[i]);
    if (!isTime(cells[0])) {
      if (rows.length && /^(?:orders|deals|positions|results|open positions|working orders)$/i.test(cells[0])) break;
      // Keep recognizable trading rows with a broken timestamp: the parser must
      // report these as invalid rather than losing them before quality counting.
      if (typeColumn >= 0 && /^(buy|sell)$/i.test(cells[typeColumn] ?? "")) {
        rows.push(cells);
        continue;
      }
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

function parsePositions(lines: string[], headerIndex: number, reasons = new Map<string, CloseReason>()): { trades: ExtractedTrade[]; invalid: number } {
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
    fee: col(["fee"]),
    swap: col(["swap"]),
    profit: col(["profit"]),
  };
  const trades: ExtractedTrade[] = [];
  let invalid = 0;
  for (const r of rowsAfter(lines, headerIndex)) {
    const type = r[c.type]?.toLowerCase();
    if (type !== "buy" && type !== "sell") continue;
    const optionalNumber = (index: number) => index < 0 || !r[index]?.trim() ? 0 : num(r[index]);
    const stopLoss = c.sl < 0 ? null : !r[c.sl]?.trim() ? 0 : num(r[c.sl]);
    const trade = {
      symbol: r[c.symbol],
      side: type as Side,
      volume: num(r[c.volume]),
      open_price: num(r[c.openPrice]),
      close_price: num(r[c.closePrice]),
      open_time: r[c.openTime] ?? null,
      close_time: r[c.closeTime] ?? null,
      profit: num(r[c.profit]),
      swap: optionalNumber(c.swap),
      commission: -Math.abs(optionalNumber(c.commission)) - Math.abs(optionalNumber(c.fee)),
      ticket: r[c.ticket] || null,
      ticket_kind: "position" as const,
      // An empty S/L cell means no stop loss (0); without the column it is unknown (null).
      stop_loss: stopLoss != null && Number.isFinite(stopLoss) ? stopLoss : null,
      take_profit: num(r[c.tp]) || null,
      close_reason:
        reasons.get(`${r[c.symbol]}|${r[c.closeTime]}|${num(r[c.closePrice])}`) ??
        reasons.get(`${r[c.symbol]}|${r[c.closeTime]}`) ??
        null,
      image: null,
    };
    if (trade.symbol && trade.volume > 0 && trade.open_price > 0 && trade.close_price > 0
      && [trade.profit, trade.commission, trade.swap].every(Number.isFinite)
      && parseMt5Time(trade.open_time) && parseMt5Time(trade.close_time)) {
      trades.push(trade);
    } else invalid++;
  }
  return { trades, invalid };
}

type Deal = {
  time: string;
  ticket: string | null;
  /** The order that created the deal. For an opening deal this is the position ID. */
  order: string | null;
  position: string | null;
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
  closedDeals: ClosedDeal[];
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

function parseDeals(lines: string[], headerIndex: number, positions: ExtractedTrade[] = []): { trades: ExtractedTrade[]; unmatched: number; unsupported: number; invalid: number } {
  const col = columnFinder(cellsOf(lines[headerIndex]));
  const c = {
    time: col(["time", "open time"]),
    ticket: col(["deal", "ticket"]),
    order: col(["order"]),
    position: col(["position", "position id"]),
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
  let invalid = 0;
  const seenDeals = new Set<string>();
  for (const r of rowsAfter(lines, headerIndex)) {
    const side = r[c.type]?.toLowerCase();
    if (side !== "buy" && side !== "sell") continue; // balance, credit, ...
    const optionalNumber = (index: number) => index < 0 || !r[index]?.trim() ? 0 : num(r[index]);
    const deal: Deal = {
      time: r[c.time],
      ticket: r[c.ticket] || null,
      order: c.order >= 0 ? r[c.order] || null : null,
      position: c.position >= 0 ? r[c.position] || null : null,
      symbol: r[c.symbol],
      side,
      volume: num(r[c.volume]),
      price: num(r[c.price]),
      entry: entryKind(r[c.entry]),
      costs: -Math.abs(optionalNumber(c.commission)) - Math.abs(optionalNumber(c.fee)),
      swap: optionalNumber(c.swap),
      profit: num(r[c.profit]),
      comment: c.comment >= 0 ? (r[c.comment] ?? "") : "",
    };
    if (!(deal.volume > 0 && deal.price > 0) || !deal.symbol || !parseMt5Time(deal.time)
      || ![deal.volume, deal.price, deal.profit, deal.swap, deal.costs].every(Number.isFinite)) {
      invalid++;
      continue;
    }
    // The same exported deal may appear twice in a pasted/combined statement.
    if (deal.ticket && seenDeals.has(deal.ticket)) continue;
    if (deal.ticket) seenDeals.add(deal.ticket);
    deals.push(deal);
  }

  const open: OpenDeal[] = [];
  const contractBySymbol = new Map<string, number>();
  const rebuilt = new Map<string, Rebuilt>();
  let unmatched = 0;
  let unsupported = 0;
  const netting = /\bnetting\b/i.test(lines.slice(0, headerIndex).join("\n"));
  const nettingSymbols = new Set<string>();
  const ambiguousSymbols = new Set<string>();
  const snapshotCloses = new Map<string, ExtractedTrade[]>();
  for (const position of positions) {
    const key = `${position.symbol}|${position.side}|${position.close_time}|${position.close_price}`;
    const group = snapshotCloses.get(key) ?? [];
    group.push(position);
    snapshotCloses.set(key, group);
  }

  for (const deal of deals) {
    if (deal.entry === "in") {
      const active = netting || nettingSymbols.has(deal.symbol)
        ? open.find((o) => o.symbol === deal.symbol && o.side === deal.side && o.left > 1e-9) : undefined;
      open.push({ ...deal, left: deal.volume, positionId: deal.position ?? active?.positionId ?? deal.order ?? deal.ticket });
      continue;
    }
    if (deal.entry === "reversal") {
      unsupported++; // a netting reversal closes and opens in one deal; not rebuilt
      ambiguousSymbols.add(deal.symbol);
      continue;
    }
    if (deal.entry !== "out") { unsupported++; continue; }
    if (!deal.ticket) {
      unsupported++;
      continue;
    }

    const side = deal.side === "sell" ? "buy" : "sell";
    const snapshots = (snapshotCloses.get(`${deal.symbol}|${side}|${deal.time}|${deal.price}`) ?? [])
      .filter((p) => p.ticket && p.volume >= deal.volume - 1e-9);
    const exactSnapshots = snapshots.filter((p) => Math.abs(p.volume - deal.volume) < 1e-9);
    const exactProfit = exactSnapshots.filter((p) => Math.abs(p.profit - deal.profit) < 0.01);
    const uniqueSnapshots = exactProfit.length ? exactProfit : exactSnapshots.length ? exactSnapshots : snapshots;
    const snapshotId = uniqueSnapshots.length === 1 ? uniqueSnapshots[0].ticket : null;
    if (ambiguousSymbols.has(deal.symbol) && !snapshotId && !deal.position) {
      unsupported++;
      continue;
    }

    // A close of side X closes positions of the other side, opened before it.
    const candidates = open.filter((o) => o.symbol === deal.symbol && o.side !== deal.side && o.left > 1e-9 && o.time <= deal.time
      && (!deal.position || o.positionId === deal.position));
    const whole = candidates.filter((o) => o.left >= deal.volume - 1e-9);
    const pinned = snapshotId ? whole.find((o) => o.positionId === snapshotId) : undefined;

    let parts: { open: OpenDeal; volume: number }[];
    if ((netting || nettingSymbols.has(deal.symbol)) && candidates.length) {
      const available = candidates.reduce((s, o) => s + o.left, 0);
      if (available < deal.volume - 1e-9) { unmatched++; continue; }
      // MT5 netting uses one average entry. Keep all opening lots in that average
      // after a partial close so the next close retains the same position ID.
      parts = candidates.map((o) => ({ open: o, volume: o.left * deal.volume / available }));
    } else if (pinned) {
      parts = [{ open: pinned, volume: deal.volume }];
    } else if (whole.length) {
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
      if (!best && whole.length > 1 && !deal.position) {
        // Without a position reference or account mode, guessing FIFO can turn
        // partial netting closes into different positions. Report the gap instead.
        unsupported++;
        ambiguousSymbols.add(deal.symbol);
        continue;
      }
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
      // A close spanning opening lots establishes a net position. Preserve that
      // identity and average entry for subsequent partial closes too.
      nettingSymbols.add(deal.symbol);
      const positionId = candidates[0]?.positionId ?? null;
      for (const o of candidates) o.positionId = positionId;
      parts = candidates.map((o) => ({ open: o, volume: o.left * deal.volume / available }));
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
      closedDeals: [],
    };
    const component: ClosedDeal = {
      ticket: deal.ticket,
      volume: deal.volume,
      open_price: 0,
      close_price: deal.price,
      open_time: first.time,
      close_time: deal.time,
      profit: deal.profit,
      swap: deal.swap,
      commission: deal.costs,
    };
    for (const part of parts) {
      const share = part.volume / part.open.volume;
      row.openValue += part.open.price * part.volume;
      component.open_price += part.open.price * part.volume / deal.volume;
      component.commission += part.open.costs * share;
      component.swap += part.open.swap * share;
      if (part.open.time < component.open_time) component.open_time = part.open.time;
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
    row.closedDeals.push(component);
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
    ticket_kind: "position" as const,
    // Deals do not show stop losses: unknown, not "none".
    stop_loss: null,
    take_profit: null,
    close_reason: r.reason,
    image: null,
    closed_deals: r.closedDeals.map((deal) => ({
      ...deal,
      volume: round(deal.volume, 8),
      open_price: round(deal.open_price, 8),
      profit: round(deal.profit, 2),
      // Opening costs can be shared over many partial closes. Keep fractional
      // cents here and round only after reconciliation sums the components.
      swap: round(deal.swap, 8),
      commission: round(deal.commission, 8),
    })),
  }));
  return { trades, unmatched, unsupported, invalid };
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
  let invalidPositions = 0;

  if (positionsHeader >= 0) {
    // Positions have no comment column; stop-outs are marked on the closing deals.
    const reasons = dealsHeader >= 0 ? closeReasonsFromDeals(lines, dealsHeader) : undefined;
    const { trades, invalid } = parsePositions(lines, positionsHeader, reasons);
    invalidPositions = invalid;
    if (trades.length || (invalid && dealsHeader < 0)) {
      if (dealsHeader >= 0) {
        const fromDeals = parseDeals(lines, dealsHeader, trades);
        const byTicket = new Map(fromDeals.trades.filter((t) => t.ticket).map((t) => [t.ticket, t]));
        for (const trade of trades) {
          const rebuilt = trade.ticket ? byTicket.get(trade.ticket) : undefined;
          // A snapshot may cover more than this report's Deals period. Keep the
          // known identities too; reconciliation compares coverage separately.
          if (rebuilt?.closed_deals) {
            const components = rebuilt.closed_deals;
            const volume = components.reduce((sum, deal) => sum + deal.volume, 0);
            if (volume > trade.volume + 1e-8) continue;
            if (Math.abs(volume - trade.volume) < 1e-8) {
              // A full set must agree with the authoritative position's money.
              // MT5 may display its last exit instead of the weighted exit, so
              // a display-price difference alone does not invalidate deal IDs.
              const profit = components.reduce((sum, deal) => sum + deal.profit, 0);
              const fees = components.reduce((sum, deal) => sum + Math.abs(deal.commission), 0);
              const swap = components.reduce((sum, deal) => sum + deal.swap, 0);
              if (Math.abs(profit - trade.profit) >= 0.011 || Math.abs(fees - Math.abs(trade.commission ?? 0)) >= 0.011
                || Math.abs(swap - (trade.swap ?? 0)) >= 0.011) continue;
            }
            trade.closed_deals = components;
          }
        }
      }
      return { format: "positions", trades, invalid, unmatched: 0, unsupported: 0, ...header };
    }
  }

  if (dealsHeader >= 0) {
    const { trades, unmatched, unsupported, invalid } = parseDeals(lines, dealsHeader);
    if (trades.length || unmatched || unsupported || invalid) return { format: "deals", trades, invalid, unmatched, unsupported, ...header };
  }

  if (invalidPositions) return { format: "positions", trades: [], invalid: invalidPositions, unmatched: 0, unsupported: 0, ...header };

  return null;
}
