"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { parseAmount } from "@/lib/format";
import { brokerUtcOffsetInput } from "@/lib/account-settings";

export type SettingsState = { ok?: boolean; error?: string };

const settingsSchema = z.object({
  risk_per_trade_pct: z.preprocess((v) => parseAmount(String(v)), z.number().positive().max(100)),
  max_trades_per_day: z.preprocess(
    (v) => (v === "" || v == null ? null : Number(v)),
    z.number().int().positive().nullable(),
  ),
  checklist: z
    .string()
    .transform((v) => v.split("\n").map((line) => line.trim()).filter(Boolean))
    .pipe(z.array(z.string().max(200)).max(20)),
});

/** Rules that apply to every account. */
export async function simpanPengaturan(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const { user, supabase } = await requireUser();

  const parsed = settingsSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: "Cek lagi isian: risiko per trade harus antara 0 dan 100%, jumlah trade bilangan bulat." };
  }

  const { error } = await supabase.from("trader_settings").upsert({ ...parsed.data, user_id: user.id });
  if (error) {
    console.error("Saving settings failed", error);
    return { error: "Gagal menyimpan. Coba lagi." };
  }

  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Amounts may be typed MT5-style ("1000.50") or Indonesian-style
 * ("15.000.000"). For Rupiah accounts "16.300" means sixteen thousand.
 */
function accountSchema(rupiah: boolean) {
  const optionalPositive = z.preprocess(
    (v) => (v === "" || v == null ? null : parseAmount(String(v), { thousandsDot: rupiah })),
    z.number().positive().nullable(),
  );
  return z.object({
    id: z.union([z.uuid(), z.literal("")]).optional(),
    name: z.string().trim().min(1).max(60),
    currency: z.enum(["USD", "USC", "IDR"]),
    account_number: z.preprocess(
      (v) => (typeof v === "string" && v.trim() ? v.trim() : null),
      z.string().regex(/^\d{3,20}$/).nullable(),
    ),
    starting_balance: optionalPositive,
    max_daily_loss: optionalPositive,
    broker_utc_offset_minutes: brokerUtcOffsetInput,
  });
}

/** Creates an account (no id) or updates one. */
export async function simpanAkun(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const { supabase } = await requireUser();

  const rupiah = formData.get("currency") === "IDR";
  const parsed = accountSchema(rupiah).safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: "Cek lagi: nama wajib diisi, nomor akun hanya angka, saldo dan batas rugi harus positif. Jam server broker harus UTC−12 sampai UTC+14 dalam kelipatan 15 menit." };
  }

  const { id, ...fields } = parsed.data;
  const { error } = id
    ? await supabase.from("trading_accounts").update(fields).eq("id", id)
    : await supabase.from("trading_accounts").insert(fields);
  if (error) {
    console.error("Saving trading account failed", error);
    return { error: error.code === "23505" ? "Nomor akun itu sudah dipakai akun lain di broker yang sama." : "Gagal menyimpan akun. Coba lagi." };
  }

  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Changes only the currency of an account (the dashboard toggle). Amounts are
 * not converted: this fixes an account that was saved with the wrong currency.
 */
export async function ubahMataUangAkun(formData: FormData) {
  const { supabase } = await requireUser();
  const parsed = z
    .object({ id: z.uuid(), currency: z.enum(["IDR", "USD", "USC"]) })
    .safeParse({ id: formData.get("id"), currency: formData.get("currency") });
  if (!parsed.success) return;
  // Row Level Security makes sure only the owner's account changes.
  const { error } = await supabase.from("trading_accounts").update({ currency: parsed.data.currency }).eq("id", parsed.data.id);
  if (error) console.error("Changing account currency failed", error);
  revalidatePath("/", "layout");
}

/** Deletes an account and all its trades. */
export async function hapusAkun(formData: FormData) {
  const { supabase } = await requireUser();
  const id = z.uuid().safeParse(formData.get("id"));
  if (!id.success) return;

  // Row Level Security makes sure only the owner's account is deleted.
  const { error } = await supabase.from("trading_accounts").delete().eq("id", id.data);
  if (error) console.error("Delete trading account failed", error);
  revalidatePath("/", "layout");
}

/** Deletes all trades of an account but keeps the account. */
export async function kosongkanAkun(formData: FormData) {
  const { supabase } = await requireUser();
  const id = z.uuid().safeParse(formData.get("id"));
  if (!id.success) return;

  const { error } = await supabase.from("trades").delete().eq("account_id", id.data);
  if (error) console.error("Emptying trading account failed", error);
  revalidatePath("/", "layout");
}
