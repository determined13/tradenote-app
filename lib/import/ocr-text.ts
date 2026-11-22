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

import type { AccountCurrency } from "@/lib/types/trade";
import type { ExtractedTrade } from "./mt5";
import { sanitizeAmount } from "./sanitize";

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

/**
 * Amounts as MT5 shows them. Dollar and cent accounts always show two decimals
 * ("-1 691.48", "1,207.50"). Rupiah accounts show whole rupiah grouped by
 * spaces, dots or commas ("150 000", "-250.000", "150,000.00"), or a small
 * plain number ("8000").
 */
const AMOUNT: Record<"rupiah" | "decimal", RegExp> = {
  decimal: /[-+]?\s?\d{1,3}(?:[ ,]\d{3})*(?:[.,]\d{1,2})(?!\d)|[-+]?\s?\d+[.,]\d{1,2}(?!\d)/g,
  // Amounts of 100 000 and more are always grouped in MT5; a long bare number is an ID.
  rupiah: /[-+]?\s?\d{1,3}(?:[ .,]\d{3})+(?:[.,]\d{1,2})?(?!\d)|[-+]?\s?(?<![\d.,])\d+[.,]\d{1,2}(?!\d)|[-+]?\s?(?<![\d.,])\d{1,5}(?!\d)/g,
};

/** The last signed amount in a text, read in the account's currency. */
function lastAmount(text: string, currency: AccountCurrency | null): number | null {
  const pattern = AMOUNT[currency === "IDR" ? "rupiah" : "decimal"];
  const last = [...text.matchAll(pattern)].at(-1)?.[0];
  return last ? sanitizeAmount(last.replace(/^([-+])\s/, "$1"), currency) : null;
}

/**
 * A labelled value such as "S/L: 2655.00"; 0 when shown as empty ("-"),
 * undefined when the label is absent. `read` parses the value (price or amount).
 */
function labelled(lines: string[], label: RegExp, read: (text: string) => number | null = toNumber): number | undefined {
  for (const line of lines) {
    const m = line.match(label);
    if (!m) continue;
    const value = m[1]?.trim() ?? "";
    if (!value || /^-+$/.test(value)) return 0;
    const n = read(value);
    if (n != null) return n;
  }
  return undefined;
}

function buildTrade(head: RegExpMatchArray, block: string[], currency: AccountCurrency | null): OcrTrade | null {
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
    // "64,000.10" → "64000.10": in a price, a comma before exactly three digits groups thousands.
    const rest = (timed?.rest ?? line).replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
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
  let profit = lastAmount(head[4] ?? "", currency);
  if (profit == null) {
    // A line holding nothing but the amount (dates and prices lines hold more).
    const alone = block.find((line) => {
      const found = [...line.matchAll(AMOUNT[currency === "IDR" ? "rupiah" : "decimal"])];
      return found.length === 1 && found[0][0].replace(/\s/g, "") === line.replace(/\s/g, "");
    });
    profit = alone ? lastAmount(alone, currency) : null;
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
    swap: labelled(block, /Swap\s*[:;]?\s*(-?[\d.,\s]*)/i, (v) => sanitizeAmount(v, currency)) ?? null,
    commission: labelled(block, /(?:Commission|Charges|Komisi)\s*[:;]?\s*(-?[\d.,\s]*)/i, (v) => sanitizeAmount(v, currency)) ?? null,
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
export function parseMt5OcrText(text: string, currency: AccountCurrency | null = null): { trades: OcrTrade[]; invalid: number } {
  const lines = text.split(/\r?\n/).map(normalize).filter(Boolean);
  const trades: OcrTrade[] = [];
  let invalid = 0;

  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(HEAD);
    if (!head) continue;
    // Everything up to the next position belongs to this one.
    const block: string[] = [];
    for (let j = i + 1; j < lines.length && !HEAD.test(lines[j]); j++) block.push(lines[j]);
    const trade = buildTrade(head, block, currency);
    if (trade) trades.push(trade);
    else invalid++;
  }
  return { trades, invalid };
}
