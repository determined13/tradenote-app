"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { parseAmount } from "@/lib/format";

export type SettingsState = { ok?: boolean; error?: string };

/**
 * Amounts may be typed MT5-style ("1000.50") or Indonesian-style
 * ("15.000.000"). For Rupiah accounts "16.300" means sixteen thousand.
 */
function settingsSchema(rupiah: boolean) {
  const optionalPositive = z.preprocess(
    (v) => (v === "" || v == null ? null : parseAmount(String(v), { thousandsDot: rupiah })),
    z.number().positive().nullable(),
  );
  return z.object({
    account_currency: z.enum(["USD", "USC", "IDR"]),
    starting_balance: optionalPositive,
    risk_per_trade_pct: z.preprocess((v) => parseAmount(String(v)), z.number().positive().max(100)),
    max_daily_loss: optionalPositive,
    max_trades_per_day: z.preprocess(
      (v) => (v === "" || v == null ? null : Number(v)),
      z.number().int().positive().nullable(),
    ),
    checklist: z
      .string()
      .transform((v) => v.split("\n").map((line) => line.trim()).filter(Boolean))
      .pipe(z.array(z.string().max(200)).max(20)),
  });
}

export async function simpanPengaturan(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const { user, supabase } = await requireUser();

  const rupiah = formData.get("account_currency") === "IDR";
  const parsed = settingsSchema(rupiah).safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: "Cek lagi isian: angka harus positif dan risiko per trade maksimal 100%." };
  }

  const { error } = await supabase.from("trader_settings").upsert({ ...parsed.data, user_id: user.id });
  if (error) {
    console.error("Saving settings failed", error);
    return { error: "Gagal menyimpan. Coba lagi." };
  }

  revalidatePath("/", "layout");
  return { ok: true };
}
