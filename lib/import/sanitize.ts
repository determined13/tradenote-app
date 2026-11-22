// Cleans numbers read from MT5 screenshots (by the AI or by OCR) before they
// are trusted. The AI may answer with text or with a number it converted
// itself, and MT5 shows thousands in several ways: "150 000", "150.000",
// "150,000.00" or "-2 450 000". Pure functions, shared by server and browser.

import type { AccountCurrency } from "@/lib/types/trade";

/** Unicode minus, dashes and every kind of space MT5 or OCR may produce. */
function clean(text: string): string {
  return text
    .replace(/[−–—]/g, "-")
    .replace(/[\s   ]/g, "")
    .replace(/^\+/, "");
}

/**
 * Turns a decimal text into a number. `groupsOfThree` decides what a lone
 * separator followed by exactly three digits means: thousands ("150.000" →
 * 150000) or decimals ("2650.500" → 2650.5).
 */
function parseDecimal(raw: string, groupsOfThree: "thousands" | "decimal"): number | null {
  let s = clean(raw);
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true; // accounting style: (1 500)
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;

  const dots = (s.match(/\./g) ?? []).length;
  const commas = (s.match(/,/g) ?? []).length;
  if (dots && commas) {
    // Both appear: whichever comes last is the decimal separator.
    const decimal = s.lastIndexOf(",") > s.lastIndexOf(".") ? "," : ".";
    const thousands = decimal === "," ? "." : ",";
    if (s.split(decimal).length > 2) return null;
    const [whole, fraction] = s.split(decimal);
    if (!/^\d{1,3}([.,]\d{3})*$/.test(whole) || whole.includes(decimal)) return null;
    s = `${whole.split(thousands).join("")}.${fraction}`;
  } else if (dots || commas) {
    const separator = dots ? "." : ",";
    const parts = s.split(separator);
    const grouped = parts.length > 1 && /^\d{1,3}$/.test(parts[0]) && parts.slice(1).every((p) => /^\d{3}$/.test(p));
    if (parts.length > 2) {
      // "1.234.567" or "1,234,567": only valid as thousands.
      if (!grouped) return null;
      s = parts.join("");
    } else if (grouped && groupsOfThree === "thousands") {
      s = parts.join("");
    } else if (grouped && separator === "," && groupsOfThree === "decimal") {
      // "1,207" in an MT5 (English) layout is one thousand two hundred seven.
      s = parts.join("");
    } else {
      s = parts.join(".");
    }
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

/**
 * A money amount (profit, swap, commission) in the account's currency.
 * Rupiah has no decimals in practice, so a lone "." or "," before exactly
 * three digits is a thousands separator and the result is a whole number:
 * "-250.000" → -250000, "150 000" → 150000, "150,000.00" → 150000.
 */
export function sanitizeAmount(value: unknown, currency: AccountCurrency | null): number | null {
  const rupiah = currency === "IDR";
  let n: number | null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    // A Rupiah amount never has a fraction: -2.45 is "-2.450" cut at the thousands
    // dot by whoever converted it. The real value is unknown, so reject the row.
    if (rupiah && !Number.isInteger(value)) return null;
    n = value;
  } else if (typeof value === "string") {
    const text = value.replace(/Rp|IDR|USD|USC|\$/gi, "");
    n = parseDecimal(text, rupiah ? "thousands" : "decimal");
  } else return null;
  if (n == null) return null;
  return rupiah ? Math.round(n) : Math.round(n * 100) / 100;
}

/** An instrument price such as "2650.50", "1.08500" or "2 650.50": "." is always the decimal point. */
export function sanitizePrice(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  return parseDecimal(value.replace(/[A-Za-z$]/g, ""), "decimal");
}

/**
 * A lot size: always a small decimal such as 0.01, 0.10 or 1.50. Accepts a
 * comma decimal ("0,01") and repairs the dot OCR often loses ("001" → 0.01).
 */
export function sanitizeLot(value: unknown): number | null {
  let n: number | null = null;
  if (typeof value === "number") n = Number.isFinite(value) ? value : null;
  else if (typeof value === "string") {
    const s = clean(value).replace(/lots?$/i, "").replace(",", ".");
    if (/^0\d+$/.test(s)) n = Number(`0.${s.slice(1)}`);
    else if (/^\d+(\.\d+)?$/.test(s)) n = Number(s);
  }
  if (n == null || n <= 0) return null;
  // Lots move in steps of 0.01 (0.001 at some brokers); drop floating-point noise.
  return Math.round(n * 1000) / 1000;
}

/** Fields of one raw trade that hold money, prices or a lot size. */
const MONEY = ["profit", "swap", "commission"] as const;
const PRICES = ["open_price", "close_price", "stop_loss", "take_profit"] as const;

/**
 * Cleans one raw trade from the AI before it is validated. Values that cannot
 * be read become null, so validation rejects the row instead of saving a
 * wrong number.
 */
export function sanitizeTrade(raw: unknown, currency: AccountCurrency | null): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const trade: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  if ("volume" in trade) trade.volume = sanitizeLot(trade.volume);
  for (const key of MONEY) if (key in trade && trade[key] != null) trade[key] = sanitizeAmount(trade[key], currency);
  for (const key of PRICES) if (key in trade && trade[key] != null) trade[key] = sanitizePrice(trade[key]);
  return trade;
}

/**
 * Whether the profits look like they belong to another currency than the one
 * chosen. Uses profit per lot: a Rupiah account shows hundreds of thousands to
 * millions per lot, a dollar or cent account hundreds to tens of thousands.
 */
export function currencyMismatch(
  trades: { profit: number; volume: number }[],
  currency: AccountCurrency,
): "looks_rupiah" | "looks_not_rupiah" | null {
  const ratios = trades
    .filter((t) => t.volume > 0 && t.profit !== 0)
    .map((t) => Math.abs(t.profit) / t.volume)
    .sort((a, b) => a - b);
  if (ratios.length < 3) return null;
  const median = ratios[Math.floor(ratios.length / 2)];
  if (currency !== "IDR" && median >= 2_000_000) return "looks_rupiah";
  if (currency === "IDR" && median <= 20_000) return "looks_not_rupiah";
  return null;
}
