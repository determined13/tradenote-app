import "server-only";

import { z } from "zod";
import { AiUnavailableError, generateJSON, type AiImage } from "@/lib/groq";
import { toAccountCurrency, type DetectedAccount } from "./accounts";
import { extractedTradeSchema, type ExtractedTrade } from "./mt5";

// The answer's shape, spelled out in the prompt (JSON mode guarantees valid JSON, not this shape;
// every entry is validated with zod afterwards).
const SHAPE = `
Answer with one JSON object and nothing else, in exactly this shape:
{
  "trades": [
    {
      "symbol": string,
      "side": "buy" | "sell",
      "volume": number,
      "open_price": number,
      "close_price": number,
      "open_time": string | null,
      "close_time": string,
      "profit": number,
      "swap": number | null,
      "commission": number | null,
      "ticket": string | null,
      "ticket_kind": "position" | "deal" | null,
      "stop_loss": number | null,
      "take_profit": number | null,
      "image": number | null
    }
  ],
  "account_number": string | null,
  "account_currency": string | null,
  "note": string | null
}
note: a short remark in Indonesian only if some input is not a trade history or is unreadable; otherwise null.`;

const RULES = `
Rules:
- Output one entry per CLOSED position (a trade with both an open and a close price).
- Skip balance, deposit, withdrawal, credit and bonus rows, summary/total rows, open positions and pending orders.
- The same position can appear in more than one screenshot. Output it each time; duplicates are removed later.
- Copy numbers exactly as shown. Use "." as the decimal separator and no thousands separators.
- profit is negative for a loss (often shown in red or with a minus sign).
- Write times as "YYYY-MM-DD HH:MM:SS" exactly as displayed. Do not convert time zones.
- If only one time is shown for a position, it is the close time: set open_time to null.
- side is "buy" or "sell".
- ticket is the position or deal ID (for example "#51234567" → "51234567"), or null.
- ticket_kind is "position" or "deal" only when the source explicitly labels that kind of ID. Otherwise null. Never guess: these IDs have different meanings.
- stop_loss / take_profit: the S/L and T/P values if shown; 0 if shown as 0.00; null if not visible at all.
- image: the number (1, 2, …) of the screenshot the row is in, counting in the order given.
- Use null for anything not visible. Never guess.
- account_number / account_currency: fill only when the input clearly shows them (for example
  "A/C No: 12345", "Currency: USC", or a currency code next to the balance). Never guess.
- If nothing usable is found, return an empty trades list and explain briefly in note.
${SHAPE}`;

const SCREENSHOT_PROMPT = `These are screenshots of the MetaTrader 5 mobile app, History tab (Positions or Deals).
Each position row shows the symbol with side and volume (for example "XAUUSD, sell 0.02"),
the open price and close price (for example "2650.50 → 2645.30"), the profit on the right,
and a date-time such as "2024.11.05 14:23:11". An expanded row may also show the open time,
S/L, T/P, Swap, Commission and the position ID.
Extract every closed position from all screenshots.
${RULES}`;

const REPORT_PROMPT = `Below is a broker trading report pasted by the user (for example a daily
confirmation email or an MT5 statement). It may be a table, tab-separated text or loose text.
Extract every closed position.
${RULES}

Report:
"""
`;

const resultSchema = z.object({
  trades: z.array(z.unknown()).default([]),
  note: z.string().nullable().optional(),
  account_number: z.union([z.string(), z.number()]).nullable().optional(),
  account_currency: z.string().nullable().optional(),
});

export type ExtractResult = {
  trades: ExtractedTrade[];
  /** Entries the reader returned that failed validation. */
  invalid: number;
  note: string | null;
  /** Account details the input shows, if any. */
  detected: DetectedAccount;
};


function validate(raw: unknown): ExtractResult {
  const parsed = resultSchema.safeParse(raw);
  // JSON mode guarantees JSON, not this shape. A wrong shape is an AI failure, so the caller can fall back.
  if (!parsed.success) throw new AiUnavailableError("failed", "AI answer has the wrong shape");

  const trades: ExtractedTrade[] = [];
  let invalid = 0;
  for (const item of parsed.data.trades) {
    const trade = extractedTradeSchema.safeParse(item);
    if (trade.success) trades.push(trade.data);
    else invalid++;
  }
  if (trades.length === 0 && invalid > 0) throw new AiUnavailableError("failed", "AI answer has no usable trade");
  const number = String(parsed.data.account_number ?? "").match(/\d{4,}/)?.[0] ?? null;
  const detected = { number, currency: toAccountCurrency(parsed.data.account_currency), broker: null };
  return { trades, invalid, note: parsed.data.note ?? null, detected };
}

export async function extractFromScreenshots(images: AiImage[]): Promise<ExtractResult> {
  const raw = await generateJSON(SCREENSHOT_PROMPT, { images });
  return validate(raw);
}

export async function extractFromReport(text: string): Promise<ExtractResult> {
  const raw = await generateJSON(`${REPORT_PROMPT}${text}\n"""`);
  return validate(raw);
}
