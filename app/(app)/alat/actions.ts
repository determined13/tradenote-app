"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { getSettings } from "@/lib/data";

/** Adds a rule suggested from the trader's data to their pre-trade checklist. */
export async function tambahAturan(rule: string): Promise<{ ok: boolean; error?: string }> {
  const { user, supabase } = await requireUser();
  const parsed = z.string().trim().min(3).max(200).safeParse(rule);
  if (!parsed.success) return { ok: false, error: "Aturan tidak valid." };

  const settings = await getSettings();
  if (settings.checklist.includes(parsed.data)) return { ok: true };
  if (settings.checklist.length >= 20) return { ok: false, error: "Checklist sudah 20 aturan. Hapus yang lama di Pengaturan." };

  const { error } = await supabase
    .from("trader_settings")
    .upsert({ user_id: user.id, checklist: [...settings.checklist, parsed.data] });
  if (error) {
    console.error("Adding checklist rule failed", error);
    return { ok: false, error: "Gagal menambahkan. Coba lagi." };
  }
  revalidatePath("/alat");
  return { ok: true };
}
