import "server-only";

import { cache } from "react";
import { requireUser } from "@/lib/auth";
import type { Trade, TraderSettings } from "@/lib/types/trade";

export const DEFAULT_CHECKLIST = [
  "Sudah cek kalender berita high-impact hari ini",
  "Entry sesuai setup di trading plan",
  "Stop loss sudah ditentukan sebelum entry",
  "Lot sesuai kalkulator risiko",
  "Tidak sedang kesal atau buru-buru balas rugi",
];

/** All trades of the signed-in user, oldest first. */
export const getTrades = cache(async (): Promise<Trade[]> => {
  const { supabase } = await requireUser();
  const pageSize = 1000; // Supabase returns at most 1000 rows per request
  const all: Trade[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("trades")
      .select("*")
      .order("opened_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`Could not load trades: ${error.message}`);
    all.push(...data);
    if (data.length < pageSize) return all;
  }
});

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
