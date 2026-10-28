import "server-only";

import { SchemaType, type ResponseSchema } from "@google/generative-ai";
import { z } from "zod";
import { generateJSON, type GeminiImage } from "@/lib/gemini";
import { toAccountCurrency, type DetectedAccount } from "./accounts";
import { extractedTradeSchema, type ExtractedTrade } from "./mt5";

const nullableNumber = { type: SchemaType.NUMBER, nullable: true } as const;
const nullableString = { type: SchemaType.STRING, nullable: true } as const;

const responseSchema: ResponseSchema = {
  type: SchemaType.OBJECT,
  properties: {
    trades: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          symbol: { type: SchemaType.STRING },
          side: { type: SchemaType.STRING, format: "enum", enum: ["buy", "sell"] },
          volume: { type: SchemaType.NUMBER },
          open_price: { type: SchemaType.NUMBER },
          close_price: { type: SchemaType.NUMBER },
          open_time: nullableString,
          close_time: nullableString,
          profit: { type: SchemaType.NUMBER },
          swap: nullableNumber,
          commission: nullableNumber,
          ticket: nullableString,
          ticket_kind: { type: SchemaType.STRING, nullable: true, format: "enum", enum: ["position", "deal"] },
          stop_loss: nullableNumber,
          take_profit: nullableNumber,
          image: { type: SchemaType.INTEGER, nullable: true, description: "1-based number of the screenshot this row is in." },
        },
        required: ["symbol", "side", "volume", "open_price", "close_price", "profit", "close_time"],
      },
    },
    account_number: {
      ...nullableString,
      description: "The MT5 account/login number, only if clearly shown. Otherwise null.",
    },
    account_currency: {
      ...nullableString,
      description: "Account currency code (USD, USC or IDR), only if clearly shown. Otherwise null.",
    },
    note: {
      ...nullableString,
      description: "Short note in Indonesian if some input is not a trade history or is unreadable.",
    },
  },
  required: ["trades"],
};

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
- If nothing usable is found, return an empty trades list and explain briefly in note.`;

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
  /** Entries Gemini returned that failed validation. */
  invalid: number;
  note: string | null;
  /** Account details the input shows, if any. */
  detected: DetectedAccount;
};

const NO_ACCOUNT: DetectedAccount = { number: null, currency: null, broker: null };

function validate(raw: unknown): ExtractResult {
  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success) return { trades: [], invalid: 0, note: "Hasil AI tidak bisa dibaca.", detected: NO_ACCOUNT };

  const trades: ExtractedTrade[] = [];
  let invalid = 0;
  for (const item of parsed.data.trades) {
    const trade = extractedTradeSchema.safeParse(item);
    if (trade.success) trades.push(trade.data);
    else invalid++;
  }
  const number = String(parsed.data.account_number ?? "").match(/\d{4,}/)?.[0] ?? null;
  const detected = { number, currency: toAccountCurrency(parsed.data.account_currency), broker: null };
  return { trades, invalid, note: parsed.data.note ?? null, detected };
}

export async function extractFromScreenshots(images: GeminiImage[]): Promise<ExtractResult> {
  const raw = await generateJSON(SCREENSHOT_PROMPT, { images, schema: responseSchema, temperature: 0 });
  return validate(raw);
}

export async function extractFromReport(text: string): Promise<ExtractResult> {
  const raw = await generateJSON(`${REPORT_PROMPT}${text}\n"""`, { schema: responseSchema, temperature: 0 });
  return validate(raw);
}
