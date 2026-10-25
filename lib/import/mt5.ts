// Turns trades read from MT5 screenshots or broker reports into database rows.
// Pure functions, shared by the server and the import preview in the browser.

import { z } from "zod";
import type { NewTrade, TradeMarket, TradeSource } from "@/lib/types/trade";

/** Times from MT5 are stored as Indonesia Western Time (WIB, UTC+7). */
export const IMPORT_UTC_OFFSET = "+07:00";

const nullableNumber = z.number().finite().nullable().optional().transform((v) => v ?? null);
const nullableString = z.string().trim().nullable().optional().transform((v) => (v ? v : null));

/** One closed position as Gemini reads it. */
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
  stop_loss: nullableNumber,
  take_profit: nullableNumber,
  /** Why MT5 closed the position, when the report says so. */
  close_reason: z.enum(["stop-out", "sl", "tp"]).nullable().optional().transform((v) => v ?? null),
});
export type ExtractedTrade = z.infer<typeof extractedTradeSchema>;

/** A trade ready to save, before it is assigned to a trading account. */
export type ImportRow = Omit<NewTrade, "account_id">;

export type ImportResult = {
  rows: ImportRow[];
  /** Trades that could not be used, with the reason in Indonesian. */
  rejected: { trade: ExtractedTrade; reason: string }[];
};

/** "2024.11.05 14:23:11" or "2024-11-05 14:23" → ISO string in WIB. */
export function parseMt5Time(value: string | null): string | null {
  if (!value) return null;
  const m = value.trim().match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s = "00"] = m;
  const pad = (x: string) => x.padStart(2, "0");
  const iso = `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${mi}:${pad(s)}${IMPORT_UTC_OFFSET}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

export function inferMarket(symbol: string): TradeMarket {
  // Brokers prefix some symbols, for example "#XMRUSD" for crypto CFDs.
  const s = symbol.toUpperCase().replace(/^[^A-Z0-9]+/, "");
  if (/^(XAU|XAG|XPT|XPD|GOLD|SILVER|USOIL|UKOIL|WTI|BRENT|XNG|NGAS)/.test(s)) return "commodities";
  if (/(BTC|ETH|SOL|XRP|LTC|DOGE|ADA|BNB|USDT|XMR|BCH|DOT|LINK|AVAX|MATIC|POL|TRX|SHIB|TON|XLM|ATOM|NEAR|UNI|ETC|DASH|ZEC)/.test(s)) return "crypto";
  if (/(US30|US100|US500|NAS|SPX|DJ|DOW|GER|DE40|DAX|UK100|FTSE|JP225|NIKKEI|HK50|AUS200|STOXX)/.test(s)) return "indices";
  if (/^[A-Z]{6}/.test(s)) return "forex";
  return "other";
}

const round2 = (n: number) => Math.round(n * 100) / 100;
/** MT5 shows 0.00 for a stop loss or take profit that was not set. */
const positiveOrNull = (n: number | null) => (n && n > 0 ? n : null);

export function importFingerprint(t: ExtractedTrade, closedAt: string): string {
  if (t.ticket) return `T:${t.ticket}`;
  const minute = closedAt.slice(0, 16);
  return ["S", t.symbol.toUpperCase(), t.side, t.volume, t.open_price, t.close_price, minute, t.profit].join("|");
}

export function toTradeRows(trades: ExtractedTrade[], source: TradeSource): ImportResult {
  const rows: ImportRow[] = [];
  const rejected: ImportResult["rejected"] = [];
  const seen = new Set<string>();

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

    const fingerprint = importFingerprint(trade, closedAt);
    if (seen.has(fingerprint)) continue; // same trade in two screenshots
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
      // Close reasons are kept as tags, e.g. "stop-out" for a margin stop-out.
      tags: trade.close_reason ? [trade.close_reason] : [],
      source,
      import_fingerprint: fingerprint,
    });
  }

  return { rows, rejected };
}
