"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";

export type SettingsState = { ok?: boolean; error?: string };

/** Empty field → null; otherwise a positive number. */
const optionalPositive = z.preprocess(
  (v) => (v === "" || v == null ? null : Number(String(v).replace(",", "."))),
  z.number().positive().nullable(),
);

const schema = z.object({
  account_currency: z.enum(["USD", "USC"]),
  starting_balance: optionalPositive,
  risk_per_trade_pct: z.preprocess((v) => Number(String(v).replace(",", ".")), z.number().positive().max(100)),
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

export async function simpanPengaturan(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const { user, supabase } = await requireUser();

  const parsed = schema.safeParse(Object.fromEntries(formData));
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
