// Turns trades read from MT5 screenshots or broker reports into database rows.
// Pure functions, shared by the server and the import preview in the browser.

import { z } from "zod";
import type { NewTrade, TradeMarket, TradeSource } from "@/lib/types/trade";

/** Times from MT5 are stored as Indonesia Western Time (WIB, UTC+7). */
export const IMPORT_UTC_OFFSET = "+07:00";

const nullableNumber = z.number().finite().nullable().optional().transform((v) => v ?? null);
const nullableString = z.string().trim().nullable().optional().transform((v) => (v ? v : null));

/** A stable closing-deal identity, retained when a position has several partial closes. */
export const closedDealSchema = z.object({
  ticket: z.string().regex(/^\d+$/),
  volume: z.number().positive(),
  open_price: z.number().positive(),
  close_price: z.number().positive(),
  open_time: z.string(),
  close_time: z.string(),
  profit: z.number().finite(),
  swap: z.number().finite(),
  commission: z.number().finite(),
});
export type ClosedDeal = z.infer<typeof closedDealSchema>;

/** One closed position as a reader (AI, OCR or a report parser) returns it. */
export const extractedTradeSchema = z.object({
  symbol: z.string().trim().min(1).max(32),
  side: z.string().transform((v) => v.trim().toLowerCase()).pipe(z.enum(["buy", "sell"])),
  volume: z.number().positive(),
  open_price: z.number().positive(),
  close_price: z.number().positive(),
  open_time: nullableString,
  close_time: nullableString,
  profit: z.number().finite(),
  swap: nullableNumber,
  commission: nullableNumber,
  // Keep only the ID digits: the AI sometimes adds stray text to this field.
  ticket: z
    .union([z.string(), z.number()])
    .nullable()
    .optional()
    .transform((v) => (v == null ? null : (String(v).match(/\d{3,}/)?.[0] ?? null))),
  /** Position IDs and deal IDs belong to different namespaces in MT5. */
  ticket_kind: z.enum(["position", "deal"]).nullable().optional(),
  stop_loss: nullableNumber,
  take_profit: nullableNumber,
  /** Which screenshot (1, 2, …) the trade was read from, when there are several. */
  image: z.number().int().positive().nullable().optional().transform((v) => v ?? null),
  /** Assigned across the whole preview, before save requests are split into batches. */
  occurrence: z.number().int().nonnegative().optional(),
  /** Why MT5 closed the position, when the report says so. */
  close_reason: z.enum(["stop-out", "sl", "tp"]).nullable().optional().transform((v) => v ?? null),
  /** Known closing deals; absent for a position snapshot without a Deals table. */
  closed_deals: z.array(closedDealSchema).optional(),
});
export type ExtractedTrade = z.infer<typeof extractedTradeSchema>;

/** A trade ready to save, before it is assigned to a trading account. */
export type ImportRow = Omit<NewTrade, "account_id">;

export type ImportResult = {
  rows: ImportRow[];
  /** Trades that could not be used, with the reason in Indonesian. */
  rejected: { trade: ExtractedTrade; reason: string }[];
  /** The same trade read twice (overlapping screenshots), kept once. */
  merged: number;
};

/** "2024.11.05 14:23:11" or "2024-11-05 14:23" → ISO string in WIB. */
export function parseMt5Time(value: string | null): string | null {
  if (!value) return null;
  const m = value.trim().match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s = "00"] = m;
  const parts = [y, mo, d, h, mi, s].map(Number);
  const calendar = new Date(0);
  calendar.setUTCFullYear(parts[0], parts[1] - 1, parts[2]);
  calendar.setUTCHours(parts[3], parts[4], parts[5], 0);
  if (
    parts[0] < 1 || calendar.getUTCFullYear() !== parts[0] || calendar.getUTCMonth() !== parts[1] - 1 ||
    calendar.getUTCDate() !== parts[2] || calendar.getUTCHours() !== parts[3] ||
    calendar.getUTCMinutes() !== parts[4] || calendar.getUTCSeconds() !== parts[5]
  ) return null;
  const pad = (x: string) => x.padStart(2, "0");
  const iso = `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${mi}:${pad(s)}${IMPORT_UTC_OFFSET}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/** US Treasury and other government bond symbols, and the main Treasury ETFs. */
const BONDS = /^(US|UST|T)(0?2|0?5|10|20|30)Y(R)?$|^(TNOTE|TBOND|USTBOND|USTNOTE|UST|BUND|EUBUND|BOBL|SCHATZ|GILT|UKGILT|BTP|OAT|JGB|IDGB)$|^(TLT|IEF|SHY|IEI|TLH|GOVT|BND|AGG|SGOV|BIL|VGIT|VGLT|SCHO|SCHR)$/;
/** Index CFD names that are short like stock tickers, or that the substring rule below misses. */
const INDEX_NAMES = /^(NAS|NASDAQ|NASUSD|NDX|DJI|DJIA|DJUSD|DJ\d+|DJI\d+|SPX|SPX\d+|DAX|FTSE|CAC|CAC40|IBEX|IBEX35|SMI|SMI20|AEX|HSI|NIFTY|NIFTY50|FCHI|SPI|SPI200|TWN|STI|KOSPI|CN50|CHINA50|FRA40|EU50|ESP35|SWI20|NETH25|SA40|RUSSELL|DXY|USDX|VIX)$/;
/** Futures roots (oil, gas, metals, index and bond futures, grains, softs). */
const FUTURES = /^(CL|NG|GC|SI|HG|PL|PA|ES|NQ|YM|RTY|ZB|ZN|ZF|ZT|ZC|ZS|ZW|KC|CC|SB|CT|HO|RB|BZ|MES|MNQ|MYM|M2K|MGC|MCL|FDAX|FESX)$/;
/** Crypto tickers too short or too new for the substring rule below. */
const CRYPTO_NAMES = /^(PEPE|ARB|SUI|APT|FIL|OP|INJ|SEI|TIA|WIF|BONK|JUP|FLOKI|RNDR|RENDER|IMX|STX|HBAR|ICP|AAVE|MKR|GRT|ALGO|EGLD|SAND|MANA|AXS|CRV|LDO|KAS|FET|WLD|ORDI|TAO|ENA|JTO|PYTH|STRK|ZRO|BOND)(USD|USDT|USDC)?$/;
/** Commodity words that look like stock tickers. */
const COMMODITY_NAMES = /^(OIL|GAS|COPPER|COCOA|COFFEE|SUGAR|CORN|WHEAT|SOYBEAN|COTTON)$/;
/** Exchange suffixes of stock CFDs; ".JK" and ".IDX" are the Indonesia Stock Exchange. */
const EXCHANGE = /[._\-:](US|NAS|NASDAQ|NYSE|NYS|OQ|ARCA|AMEX|JK|IDX)$/;
/** Account-type suffixes brokers add to any symbol ("EURUSD.m", "AAPL.cash"). */
const ACCOUNT_SUFFIX = /[._\-](CASH|M|R|C|PRO|ECN|STP|RAW)$/;

/**
 * Market of an MT5 symbol. Stock CFDs usually carry an exchange suffix or a
 * "#" prefix ("AAPL.US", "#TSLA", "NVDA.NAS", "BBCA.JK" for Indonesian
 * stocks); a bare ticker of 1-5 letters is a stock unless it is a known
 * index, futures, crypto or commodity name.
 */
export function inferMarket(symbol: string): TradeMarket {
  const upper = symbol.toUpperCase().trim();
  // Brokers wrap or prefix some symbols: "#XMRUSD" for crypto CFDs, "[DJI30]" for indices.
  const s = upper.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, "");
  const withoutAccount = s.replace(ACCOUNT_SUFFIX, "");
  const base = withoutAccount.replace(EXCHANGE, "");
  if (BONDS.test(base)) return "bonds";
  if (/^(XAU|XAG|XPT|XPD|GOLD|SILVER|USOIL|UKOIL|WTI|BRENT|XNG|NGAS|XTI|XBR)/.test(s) || COMMODITY_NAMES.test(base)) return "commodities";
  if (FUTURES.test(base)) return "futures";
  if (INDEX_NAMES.test(base)) return "indices";
  if (CRYPTO_NAMES.test(base)) return "crypto";
  // An exchange suffix or a "#" ticker marks a stock CFD, whatever letters it contains.
  if (EXCHANGE.test(withoutAccount) || /^#[A-Z]{1,5}$/.test(upper)) return "stocks";
  if (/(BTC|ETH|SOL|XRP|LTC|DOGE|ADA|BNB|USDT|XMR|BCH|DOT|LINK|AVAX|MATIC|POL|TRX|SHIB|TON|XLM|ATOM|NEAR|UNI|ETC|DASH|ZEC)/.test(s)) return "crypto";
  if (/(US30|US100|US500|US2000|NAS|SPX|SP500|DJ|DOW|GER|DE30|DE40|DAX|UK100|FTSE|JP225|NIKKEI|HK50|AUS200|STOXX|IDX30|JKSE|IHSG|LQ45|USTEC)/.test(s)) return "indices";
  if (/^[A-Z]{6}/.test(s)) return "forex";
  if (/^[A-Z]{1,5}$/.test(base)) return "stocks";
  return "other";
}

const round2 = (n: number) => Math.round(n * 100) / 100;
/** MT5 shows 0.00 for a stop loss or take profit that was not set. */
const positiveOrNull = (n: number | null) => (n && n > 0 ? n : null);

/**
 * Identity of an imported trade, so re-imports are skipped.
 * - With a ticket: the MT5 position ID ("T:…"), the same in Positions and Deals reports.
 * - Without one (screenshots): the trade's numbers to the second, plus `occurrence`
 *   (0, 1, …) to keep identical-looking trades in the same screenshot apart.
 */
export function importFingerprint(t: ExtractedTrade, closedAt: string, occurrence = 0): string {
  if (t.ticket) return `T:${t.ticket}`;
  const second = closedAt.slice(0, 19);
  const base = ["S", t.symbol.toUpperCase(), t.side, t.volume, t.open_price, t.close_price, second, t.profit].join("|");
  return occurrence ? `${base}#${occurrence}` : base;
}

/** Recompute identity once for the whole input so batch boundaries cannot reset twins. */
export function withImportOccurrences(trades: ExtractedTrade[]): ExtractedTrade[] {
  const perImage = new Map<string, number>();
  return trades.map((trade) => {
    const closedAt = parseMt5Time(trade.close_time);
    const openedAt = parseMt5Time(trade.open_time) ?? closedAt;
    if (trade.ticket || !closedAt || !openedAt || Date.parse(openedAt) > Date.parse(closedAt)) {
      return { ...trade, occurrence: undefined };
    }
    const key = `${trade.image ?? 0}|${importFingerprint(trade, closedAt)}`;
    const occurrence = perImage.get(key) ?? 0;
    perImage.set(key, occurrence + 1);
    return { ...trade, occurrence };
  });
}

export function toTradeRows(trades: ExtractedTrade[], source: TradeSource): ImportResult {
  const rows: ImportRow[] = [];
  const rejected: ImportResult["rejected"] = [];
  const seen = new Set<string>();
  let merged = 0;
  // How many identical-looking trades each screenshot has shown so far.
  const perImage = new Map<string, number>();

  for (const trade of trades) {
    const closedAt = parseMt5Time(trade.close_time);
    if (!closedAt) {
      rejected.push({ trade, reason: "Waktu tutup tidak terbaca" });
      continue;
    }
    const openedAt = parseMt5Time(trade.open_time) ?? closedAt;
    if (Date.parse(openedAt) > Date.parse(closedAt)) {
      rejected.push({ trade, reason: "Waktu buka setelah waktu tutup" });
      continue;
    }

    // Identical trades in the same screenshot are different trades; the same
    // trade seen in two overlapping screenshots gets the same fingerprint.
    const base = importFingerprint(trade, closedAt);
    const imageKey = `${trade.image ?? 0}|${base}`;
    const occurrence = trade.ticket ? 0 : (trade.occurrence ?? perImage.get(imageKey) ?? 0);
    perImage.set(imageKey, Math.max(perImage.get(imageKey) ?? 0, occurrence + 1));
    const fingerprint = importFingerprint(trade, closedAt, occurrence);
    if (seen.has(fingerprint)) {
      merged++;
      continue;
    }
    seen.add(fingerprint);

    // Commission is always a cost, whichever sign the report uses.
    const commission = -Math.abs(trade.commission ?? 0);
    const swap = trade.swap ?? 0;
    rows.push({
      symbol: trade.symbol,
      market: inferMarket(trade.symbol),
      direction: trade.side === "buy" ? "long" : "short",
      status: "closed",
      entry_price: trade.open_price,
      exit_price: trade.close_price,
      quantity: trade.volume,
      stop_loss: positiveOrNull(trade.stop_loss),
      take_profit: positiveOrNull(trade.take_profit),
      fees: round2(Math.abs(commission)),
      swap: round2(swap),
      // Net result: MT5 lists profit, swap and commission separately.
      pnl: round2(trade.profit + swap + commission),
      opened_at: openedAt,
      closed_at: closedAt,
      ticket: trade.ticket,
      // Close reasons are kept as tags ("stop-out" for a margin stop-out), and
      // "sl-unknown" when the source does not show stop losses at all.
      tags: [
        ...(trade.close_reason ? [trade.close_reason] : []),
        ...(trade.stop_loss == null ? ["sl-unknown"] : trade.stop_loss === 0 ? ["sl-none"] : []),
      ],
      source,
      import_fingerprint: fingerprint,
    });
  }

  return { rows, rejected, merged };
}
