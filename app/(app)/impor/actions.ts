"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { GeminiQuotaError } from "@/lib/gemini";
import { extractFromReport, extractFromScreenshots, type ExtractResult } from "@/lib/import/extract";
import { getSettings } from "@/lib/data";
import { MAX_IMAGE_BYTES, MAX_IMAGES, MAX_REPORT_CHARS, MAX_STATEMENT_CHARS } from "@/lib/import/limits";
import { extractedTradeSchema, toTradeRows } from "@/lib/import/mt5";
import { parseStatement } from "@/lib/import/statement";

export type ReadResult = ({ ok: true } & ExtractResult) | { ok: false; error: string };

const AI_ERROR = "AI gagal membaca data. Coba lagi, atau kirim screenshot yang lebih jelas.";
const QUOTA_ERROR = "Kuota AI untuk hari ini sudah habis. Coba lagi nanti, atau hubungi admin.";
const CONFIG_ERROR = "Layanan AI belum dikonfigurasi di server (GEMINI_API_KEY). Hubungi admin.";
const BUSY_ERROR = "Server AI sedang sibuk. Tunggu sebentar lalu coba lagi.";

function aiError(error: unknown) {
  if (error instanceof GeminiQuotaError) return QUOTA_ERROR;
  const message = String((error as Error)?.message ?? "");
  if (/GEMINI_API_KEY|API key not valid|API_KEY_INVALID/i.test(message)) return CONFIG_ERROR;
  if (/high demand|overloaded|503|abort|timeout/i.test(message)) return BUSY_ERROR;
  return AI_ERROR;
}

export async function bacaScreenshot(formData: FormData): Promise<ReadResult> {
  await requireUser();

  const files = formData.getAll("images").filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) return { ok: false, error: "Pilih minimal satu screenshot." };
  if (files.length > MAX_IMAGES) return { ok: false, error: `Maksimal ${MAX_IMAGES} screenshot sekali proses.` };
  for (const file of files) {
    if (!file.type.startsWith("image/")) return { ok: false, error: `${file.name} bukan gambar.` };
    if (file.size > MAX_IMAGE_BYTES) return { ok: false, error: `${file.name} terlalu besar (maks 4 MB).` };
  }

  try {
    const images = await Promise.all(
      files.map(async (file) => ({
        mimeType: file.type,
        base64: Buffer.from(await file.arrayBuffer()).toString("base64"),
      })),
    );
    return { ok: true, ...(await extractFromScreenshots(images)) };
  } catch (error) {
    console.error("Screenshot extraction failed", error);
    return { ok: false, error: aiError(error) };
  }
}

export async function bacaLaporan(text: string): Promise<ReadResult> {
  await requireUser();

  const report = String(text ?? "").trim();
  if (report.length < 20) return { ok: false, error: "Paste laporan broker terlebih dulu." };
  if (report.length > MAX_STATEMENT_CHARS) return { ok: false, error: "Laporan terlalu panjang. Pecah jadi beberapa bagian." };

  // Standard MT5 / broker tables are read directly: instant, exact and free.
  const statement = parseStatement(report);
  if (statement) {
    const trades = statement.trades.flatMap((t) => {
      const parsed = extractedTradeSchema.safeParse(t);
      return parsed.success ? [parsed.data] : [];
    });
    const settings = await getSettings();
    const notes = [];
    if (statement.unmatched) {
      notes.push(`${statement.unmatched} penutupan posisi dilewati karena posisi pembukanya tidak ada di laporan ini (dibuka sebelum periode laporan).`);
    }
    if (statement.currency && statement.currency !== settings.account_currency) {
      notes.push(`Laporan ini dalam ${statement.currency}, sedangkan Pengaturan memakai ${settings.account_currency}.`);
    }
    return { ok: true, trades, invalid: statement.trades.length - trades.length, note: notes.join(" ") || null };
  }

  if (report.length > MAX_REPORT_CHARS) {
    return { ok: false, error: "Format laporan tidak dikenali dan terlalu panjang untuk AI. Pecah jadi beberapa bagian." };
  }
  try {
    return { ok: true, ...(await extractFromReport(report)) };
  } catch (error) {
    console.error("Report extraction failed", error);
    return { ok: false, error: aiError(error) };
  }
}

const saveInput = z.object({
  source: z.enum(["screenshot", "broker_report"]),
  trades: z.array(extractedTradeSchema).max(2000),
  /** Fingerprints of the rows the user kept in the preview. */
  include: z.array(z.string()).max(2000),
});

export type SaveResult =
  | { ok: true; inserted: number; duplicates: number }
  | { ok: false; error: string };

export async function simpanImpor(input: z.input<typeof saveInput>): Promise<SaveResult> {
  const { user, supabase } = await requireUser();

  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Data impor tidak valid." };

  // Rebuild rows on the server; never trust rows built in the browser.
  const keep = new Set(parsed.data.include);
  const rows = toTradeRows(parsed.data.trades, parsed.data.source)
    .rows.filter((row) => keep.has(row.import_fingerprint!))
    .map((row) => ({ ...row, user_id: user.id }));
  if (rows.length === 0) return { ok: false, error: "Tidak ada trade yang dipilih." };

  const { data, error } = await supabase
    .from("trades")
    .upsert(rows, { onConflict: "user_id,import_fingerprint", ignoreDuplicates: true })
    .select("id");
  if (error) {
    console.error("Saving imported trades failed", error);
    return { ok: false, error: "Gagal menyimpan trade. Coba lagi." };
  }

  revalidatePath("/", "layout");
  return { ok: true, inserted: data.length, duplicates: rows.length - data.length };
}
