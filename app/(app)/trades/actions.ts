"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";

export async function hapusTrade(formData: FormData) {
  const { supabase } = await requireUser();
  const id = z.uuid().safeParse(formData.get("id"));
  if (!id.success) return;

  // Row Level Security makes sure only the owner's trade is deleted.
  const { error } = await supabase.from("trades").delete().eq("id", id.data);
  if (error) console.error("Delete trade failed", error);
  revalidatePath("/", "layout");
}
