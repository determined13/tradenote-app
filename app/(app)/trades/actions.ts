"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";

/** Deletes one trade (the row's trash button). */
export async function hapusTrade(formData: FormData) {
  const { supabase } = await requireUser();
  const id = z.uuid().safeParse(formData.get("id"));
  if (!id.success) return;

  // Row Level Security makes sure only the owner's trade is deleted.
  const { error } = await supabase.from("trades").delete().eq("id", id.data);
  if (error) console.error("Delete trade failed", error);
  revalidatePath("/", "layout");
}

/** Deletes every checked trade. */
export async function hapusBanyakTrade(formData: FormData) {
  const { supabase } = await requireUser();
  const ids = z.array(z.uuid()).max(5000).safeParse(formData.getAll("ids"));
  if (!ids.success || ids.data.length === 0) return;

  // Small batches keep the request URL short.
  for (let i = 0; i < ids.data.length; i += 100) {
    const { error } = await supabase.from("trades").delete().in("id", ids.data.slice(i, i + 100));
    if (error) {
      console.error("Bulk delete trades failed", error);
      break;
    }
  }
  revalidatePath("/", "layout");
}
