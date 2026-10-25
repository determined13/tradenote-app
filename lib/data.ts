import "server-only";

import { cache } from "react";
import { requireUser } from "@/lib/auth";
import type { Trade, TraderSettings, TradingAccount } from "@/lib/types/trade";

export const DEFAULT_CHECKLIST = [
  "Sudah cek kalender berita high-impact hari ini",
  "Entry sesuai setup di trading plan",
  "Stop loss sudah ditentukan sebelum entry",
  "Lot sesuai kalkulator risiko",
  "Tidak sedang kesal atau buru-buru balas rugi",
];

const PAGE_SIZE = 1000; // Supabase returns at most 1000 rows per request

/** Trades of one account, oldest first. Only this account is loaded, so pages stay fast with many accounts. */
export const getTradesForAccount = cache(async (accountId: string): Promise<Trade[]> => {
  const { supabase } = await requireUser();
  const all: Trade[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("trades")
      .select("*")
      .eq("account_id", accountId)
      .order("opened_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load trades: ${error.message}`);
    all.push(...data);
    if (data.length < PAGE_SIZE) return all;
  }
});

/** Account of the most recently saved trade, or null when there are no trades. */
export const getLastUsedAccountId = cache(async (): Promise<string | null> => {
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("trades")
    .select("account_id")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load the latest trade: ${error.message}`);
  return data?.account_id ?? null;
});

/** Symbols traded per account, used to guess the account of a screenshot. */
export const getSymbolsByAccount = cache(async (): Promise<Map<string, Set<string>>> => {
  const { supabase } = await requireUser();
  const symbols = new Map<string, Set<string>>();
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("trades")
      .select("account_id, symbol")
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load symbols: ${error.message}`);
    for (const row of data) {
      if (!symbols.has(row.account_id)) symbols.set(row.account_id, new Set());
      symbols.get(row.account_id)!.add(row.symbol);
    }
    if (data.length < PAGE_SIZE) return symbols;
  }
});

/** Number of trades per account id. */
export const getTradeCounts = cache(async (accountIds: string[]): Promise<Record<string, number>> => {
  const { supabase } = await requireUser();
  const counts = await Promise.all(
    accountIds.map(async (id) => {
      const { count } = await supabase.from("trades").select("id", { count: "exact", head: true }).eq("account_id", id);
      return [id, count ?? 0] as const;
    }),
  );
  return Object.fromEntries(counts);
});

/** The user's trading accounts, oldest first. */
export const getAccounts = cache(async (): Promise<TradingAccount[]> => {
  const { supabase } = await requireUser();
  const { data, error } = await supabase.from("trading_accounts").select("*").order("created_at", { ascending: true });
  if (error) throw new Error(`Could not load accounts: ${error.message}`);
  return data;
});

/**
 * The account chosen with ?akun=<id>; otherwise the account of the most
 * recently saved trade, else the first account. Includes that account's trades.
 */
export async function getSelectedAccount(akun: string | string[] | undefined) {
  const accounts = await getAccounts();
  const requested = typeof akun === "string" ? accounts.find((a) => a.id === akun) : undefined;
  const lastUsed = requested ? null : await getLastUsedAccountId();
  const account = requested ?? accounts.find((a) => a.id === lastUsed) ?? accounts[0] ?? null;
  return { accounts, account, trades: account ? await getTradesForAccount(account.id) : [] };
}

/** The user's settings, or defaults if they never saved any. */
export const getSettings = cache(async (): Promise<TraderSettings> => {
  const { user, supabase } = await requireUser();
  const { data, error } = await supabase.from("trader_settings").select("*").maybeSingle();
  if (error) throw new Error(`Could not load settings: ${error.message}`);
  return (
    data ?? {
      user_id: user.id,
      account_currency: "USD",
      starting_balance: null,
      risk_per_trade_pct: 1,
      max_daily_loss: null,
      max_trades_per_day: null,
      checklist: DEFAULT_CHECKLIST,
      updated_at: new Date(0).toISOString(),
    }
  );
});
