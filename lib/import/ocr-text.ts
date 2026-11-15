// Reads closed positions from OCR text of an MT5 mobile History screenshot.
// No AI and no API key: plain pattern matching, so it also runs in the browser.
//
// A position looks like this (the profit and the time sit on the right):
//   XAUUSD, sell 0.02                 -10.40
//   2650.50 → 2645.30    2024.11.05 14:23:11
// An expanded row adds lines such as "S/L: 2655.00", "T/P: -", "Swap: 0.00",
// "Open: 2024.11.05 14:00:02" and "#51234567".
//
// OCR drops small glyphs, most often the minus sign. MT5's Profit column is the
// price result alone (swap and commission are separate), so the sign is taken
// from the price move, which OCR reads far more reliably than a thin "-".

import type { ExtractedTrade } from "./mt5";

export type OcrTrade = Omit<ExtractedTrade, "image" | "occurrence" | "close_reason" | "closed_deals">;

const HEAD = /^[^A-Za-z0-9#]*([A-Za-z#][A-Za-z0-9#._]{2,31}?)\s*[,.;:]?\s+(buy|sell)\s+(\d+(?:[.,]\d+)?)(?!\S)(.*)$/i;
const TIME = /(\d{4})[.\-/](\d{2})[.\-/](\d{2})\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?/;
// No spaces inside a price: a stray digit from the arrow must not merge into the next price.
const NUMBER = /\d+(?:\.\d+)?/g;

/** Typographic dashes and the letters OCR confuses inside numbers. */
const normalize = (line: string) =>
  line
    .replace(/[\u2212\u2013\u2014]/g, "-")
    .replace(/\u00a0/g, " ")
    // "1,207.50" → "1207.50": a comma before exactly three digits is a thousands separator.
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .trim();

function toNumber(text: string): number | null {
  const n = Number(text.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/** "2024.11.05 14:23:11" as MT5 shows it, or null. */
function readTime(line: string): { time: string; rest: string } | null {
  const m = line.match(TIME);
  if (!m) return null;
  const [all, y, mo, d, h, mi, s] = m;
  if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31 || Number(h) > 23 || Number(mi) > 59) return null;
  return { time: `${y}.${mo}.${d} ${h.padStart(2, "0")}:${mi}:${s ?? "00"}`, rest: line.replace(all, " ") };
}

/** The last signed amount in a text, such as "-1 691.48" or "+12.30". */
function lastAmount(text: string): number | null {
  const matches = [...text.matchAll(/[-+]?\s?\d[\d ]*[.,]\d{1,2}(?!\d)/g)];
  const last = matches.at(-1)?.[0];
  return last ? toNumber(last.replace(/\s/g, "")) : null;
}

/** A labelled value such as "S/L: 2655.00"; 0 when shown as empty ("-"), undefined when the label is absent. */
function labelled(lines: string[], label: RegExp): number | undefined {
  for (const line of lines) {
    const m = line.match(label);
    if (!m) continue;
    const value = m[1]?.trim() ?? "";
    if (!value || /^-+$/.test(value)) return 0;
    const n = toNumber(value);
    if (n != null) return n;
  }
  return undefined;
}

function buildTrade(head: RegExpMatchArray, block: string[]): OcrTrade | null {
  const volume = toNumber(head[3]);
  if (!volume || volume <= 0) return null;

  // The price line: two prices and, usually, the close time. Only the first one
  // counts, so lines of a following position whose head was not recognised
  // cannot overwrite it.
  let prices: [number, number] | null = null;
  let closeTime: string | null = null;
  let openTime: string | null = null;
  let firstTime: string | null = null;
  for (const line of block) {
    const timed = readTime(line);
    const rest = timed?.rest ?? line;
    const labelledLine = /[A-Za-z]{3,}/.test(rest);
    if (timed) {
      firstTime ??= timed.time;
      // "Open: 2024.11.05 14:00:02" on an expanded row.
      if (labelledLine && /open|buka/i.test(rest)) openTime ??= timed.time;
    }
    if (prices || labelledLine) continue;
    const numbers = [...rest.matchAll(NUMBER)].map((m) => ({ text: m[0], value: toNumber(m[0]) })).filter((n) => n.value != null && n.value > 0);
    // The arrow between the prices is sometimes read as a stray digit or two: drop those.
    const real = numbers.length > 2 ? numbers.filter((n) => n.text.includes(".") || n.text.replace(/\s/g, "").length > 2) : numbers;
    if (real.length < 2) continue;
    const open = real[0].value!;
    const close = real.at(-1)!.value!;
    // A position never closes at half or double its open price: that is a misread.
    if (close / open > 2 || close / open < 0.5) continue;
    prices = [open, close];
    closeTime = timed?.time ?? null;
  }
  closeTime ??= firstTime;
  if (!prices || !closeTime) return null;
  if (openTime && openTime > closeTime) openTime = null;

  // Profit sits at the end of the head line, or alone on the next line.
  let profit = lastAmount(head[4] ?? "");
  if (profit == null) {
    const alone = block.find((line) => /^[-+]?\s?\d[\d ]*[.,]\d{1,2}$/.test(line));
    profit = alone ? lastAmount(alone) : null;
  }
  if (profit == null) return null;

  const side = head[2].toLowerCase() as "buy" | "sell";
  const move = (prices[1] - prices[0]) * (side === "buy" ? 1 : -1);
  if (move !== 0) profit = Math.abs(profit) * Math.sign(move);

  const stopLoss = labelled(block, /S\s*\/\s*L\s*[:;]?\s*([-\d.\s]*)/i);
  const takeProfit = labelled(block, /T\s*\/\s*P\s*[:;]?\s*([-\d.\s]*)/i);
  const ticket = block.map((line) => line.match(/(?:#|\bID\s*[:;]?\s*)(\d{6,})/i)?.[1]).find(Boolean) ?? null;

  return {
    symbol: head[1],
    side,
    volume,
    open_price: prices[0],
    close_price: prices[1],
    // With one time shown it is the close time, as on a collapsed MT5 row.
    open_time: openTime,
    close_time: closeTime,
    profit,
    swap: labelled(block, /Swap\s*[:;]?\s*(-?[\d.\s]*)/i) ?? null,
    commission: labelled(block, /(?:Commission|Charges|Komisi)\s*[:;]?\s*(-?[\d.\s]*)/i) ?? null,
    ticket,
    // OCR cannot tell a position ID from a deal ID.
    ticket_kind: null,
    // Unknown unless the expanded row shows the label.
    stop_loss: stopLoss ?? null,
    take_profit: takeProfit ?? null,
  };
}

/**
 * Closed positions found in OCR text. `invalid` counts rows that start like a
 * position ("XAUUSD, sell 0.02") but whose prices, time or profit were unreadable.
 */
export function parseMt5OcrText(text: string): { trades: OcrTrade[]; invalid: number } {
  const lines = text.split(/\r?\n/).map(normalize).filter(Boolean);
  const trades: OcrTrade[] = [];
  let invalid = 0;

  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(HEAD);
    if (!head) continue;
    // Everything up to the next position belongs to this one.
    const block: string[] = [];
    for (let j = i + 1; j < lines.length && !HEAD.test(lines[j]); j++) block.push(lines[j]);
    const trade = buildTrade(head, block);
    if (trade) trades.push(trade);
    else invalid++;
  }
  return { trades, invalid };
}
