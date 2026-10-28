"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { GeminiQuotaError } from "@/lib/gemini";
import { extractFromReport, extractFromScreenshots, type ExtractResult } from "@/lib/import/extract";
import { getAccounts, getLastUsedAccountId, getSymbolsByAccount } from "@/lib/data";
import { dayKey, formatTime } from "@/lib/format";
import {
  sameBrokerName,
  suggestAccount,
  toAccountCurrency,
  type AccountRef,
  type AccountSuggestion,
  type DetectedAccount,
} from "@/lib/import/accounts";
import { MAX_IMAGE_BYTES, MAX_IMAGES, MAX_REPORT_CHARS, MAX_STATEMENT_CHARS } from "@/lib/import/limits";
import { extractedTradeSchema, toTradeRows } from "@/lib/import/mt5";
import { factsFromStatement, type SourceFacts } from "@/lib/import/quality";
import { parseStatement } from "@/lib/import/statement";
import { ImportConflictError, planTradeImport } from "@/lib/import/reconcile";
import type { Json } from "@/lib/types/database";
import type { Trade } from "@/lib/types/trade";

export type ReadResult =
  | ({ ok: true; account: AccountSuggestion; accounts: AccountRef[]; facts: SourceFacts } & ExtractResult)
  /** `retryAfterSec`: how long the read button waits, so retries do not burn AI quota. */
  | { ok: false; error: string; retryAfterSec?: number };

const PATIENCE = "Tiap percobaan memakai kuota AI, jadi tunggu dulu sebelum mencoba lagi.";

/** "jam 14:00 WIB" today, or "besok jam 14:00 WIB". */
function whenLabel(sec: number) {
  const at = new Date(Date.now() + sec * 1000);
  const tomorrow = dayKey(at) !== dayKey(new Date());
  return `${tomorrow ? "besok " : ""}jam ${formatTime(at.toISOString())} WIB`;
}

function aiError(error: unknown): Extract<ReadResult, { ok: false }> {
  if (error instanceof GeminiQuotaError) {
    if (error.daily) {
      // The free tier resets at midnight Pacific time (14:00 or 15:00 WIB).
      const wait = error.retryAfterSec ?? 6 * 3600;
      return {
        ok: false,
        error: `Kuota AI gratis hari ini sudah habis untuk semua model. Pulih sekitar ${whenLabel(wait)}. Sementara itu, laporan dari email broker atau file MT5 PC tetap bisa diimpor tanpa AI.`,
        retryAfterSec: wait,
      };
    }
    const wait = Math.min(Math.max(error.retryAfterSec ?? 60, 10), 120);
    return {
      ok: false,
      error: `Terlalu banyak percobaan dalam semenit, jadi AI menolak sementara. Coba lagi dalam ${wait} detik.`,
      retryAfterSec: wait,
    };
  }
  const message = String((error as Error)?.message ?? "");
  if ((error as { status?: number } | null)?.status === 402 || /prepayment credits are depleted/i.test(message)) {
    return {
      ok: false,
      error: "Kredit layanan pembacaan AI habis. Hubungi admin untuk memulihkannya. Sementara itu, impor file laporan MT5 tanpa AI.",
    };
  }
  if (/GEMINI_API_KEY|API key not valid|API_KEY_INVALID/i.test(message)) {
    return { ok: false, error: "Layanan AI belum dikonfigurasi di server (GEMINI_API_KEY). Hubungi admin." };
  }
  if (/high demand|overloaded|503|abort|timeout/i.test(message)) {
    return { ok: false, error: `Server AI sedang sibuk atau lambat. ${PATIENCE}`, retryAfterSec: 20 };
  }
  return { ok: false, error: `Layanan pembacaan AI gagal memproses data. Coba lagi nanti, atau impor file laporan MT5 tanpa AI. ${PATIENCE}`, retryAfterSec: 10 };
}

/** The account an import most likely belongs to, plus all accounts for the picker. */
async function suggestFor(detected: DetectedAccount, symbols: string[]) {
  const [accounts, symbolsByAccount, lastUsedAccountId] = await Promise.all([
    getAccounts(),
    getSymbolsByAccount(),
    getLastUsedAccountId(),
  ]);
  const refs: AccountRef[] = accounts.map(({ id, name, currency, account_number, broker }) => ({ id, name, currency, account_number, broker }));
  const account = suggestAccount({ accounts: refs, detected, symbols, symbolsByAccount, lastUsedAccountId });
  return { account, accounts: refs };
}

/** Adds the suggested account to a successful read. */
async function withAccount(result: ExtractResult, facts: SourceFacts): Promise<ReadResult> {
  const { account, accounts } = await suggestFor(result.detected, result.trades.map((t) => t.symbol));
  return { ok: true, ...result, account, accounts, facts };
}

/** Facts for a read where only the AI saw the source. */
const aiFacts = (kind: SourceFacts["kind"], invalid: number): SourceFacts => ({
  kind,
  invalid,
  unmatched: 0,
  unsupported: 0,
  reportedNet: null,
});

const suggestInput = z.object({
  detected: z.object({
    number: z.string().regex(/^\d{3,20}$/).nullable(),
    currency: z.enum(["USD", "USC", "IDR"]).nullable(),
    broker: z.string().max(80).nullable(),
  }),
  symbols: z.array(z.string().max(32)).max(5000),
});

/**
 * Account suggestion for a report the browser already read (large MT5 PC
 * files are parsed in the browser, so only this small summary is sent).
 */
export async function sarankanAkun(input: z.input<typeof suggestInput>) {
  await requireUser();
  const parsed = suggestInput.parse(input);
  return suggestFor(parsed.detected, parsed.symbols);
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
    const result = await extractFromScreenshots(images);
    return await withAccount(result, aiFacts("screenshot", result.invalid));
  } catch (error) {
    console.error("Screenshot extraction failed", error);
    return aiError(error);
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
    const invalid = statement.trades.length - trades.length;
    return withAccount(
      {
        trades,
        invalid,
        note: null,
        detected: { number: statement.accountNumber, currency: toAccountCurrency(statement.currency), broker: statement.broker },
      },
      factsFromStatement(statement, invalid),
    );
  }

  if (report.length > MAX_REPORT_CHARS) {
    return { ok: false, error: "Format laporan tidak dikenali dan terlalu panjang untuk AI. Pecah jadi beberapa bagian." };
  }
  try {
    const result = await extractFromReport(report);
    return await withAccount(result, aiFacts("ai_report", result.invalid));
  } catch (error) {
    console.error("Report extraction failed", error);
    return aiError(error);
  }
}

const duplicateInput = z.object({
  accountId: z.uuid(),
  fingerprints: z.array(z.string().max(160)).max(50000),
  /** Close time range of the import, to read only the trades that can overlap. */
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
});

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many of these trades are already saved in the account, so the preview
 * can say so before saving. Returns null when it could not check.
 */
export async function hitungDuplikat(input: z.input<typeof duplicateInput>): Promise<number | null> {
  const { supabase } = await requireUser();
  const parsed = duplicateInput.safeParse(input);
  if (!parsed.success) return null;
  const { accountId, fingerprints, from, to } = parsed.data;
  const wanted = new Set(fingerprints);
  // A day of margin either side: the same position can carry a slightly different close time per report.
  const start = new Date(Date.parse(from) - DAY_MS).toISOString();
  const end = new Date(Date.parse(to) + DAY_MS).toISOString();

  const PAGE = 1000; // PostgREST returns at most 1000 rows per request
  let found = 0;
  for (let page = 0; page < 200; page++) {
    const { data, error } = await supabase
      .from("trades")
      .select("import_fingerprint")
      .eq("account_id", accountId)
      .gte("closed_at", start)
      .lte("closed_at", end)
      .order("id")
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) {
      console.error("Duplicate check failed", error);
      return null;
    }
    for (const row of data) if (row.import_fingerprint && wanted.has(row.import_fingerprint)) found++;
    if (data.length < PAGE) break;
  }
  return found;
}

const saveInput = z.object({
  source: z.enum(["screenshot", "broker_report"]),
  trades: z.array(extractedTradeSchema).max(2000),
  /** Fingerprints of the rows the user kept in the preview. */
  include: z.array(z.string()).max(2000),
  /** An existing account, or a new one to create. */
  account: z.union([
    z.object({ id: z.uuid() }),
    z.object({
      new: z.object({
        name: z.string().trim().min(1).max(60),
        number: z.string().trim().regex(/^\d{3,20}$/).nullable(),
        broker: z.string().trim().max(60).nullable(),
        currency: z.enum(["USD", "USC", "IDR"]),
      }),
    }),
  ]),
});

export type SaveResult =
  | { ok: true; inserted: number; updated: number; duplicates: number; accountId: string }
  | { ok: false; error: string };

export async function simpanImpor(input: z.input<typeof saveInput>): Promise<SaveResult> {
  const { supabase } = await requireUser();

  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Data impor tidak valid." };

  // Rebuild rows on the server; never trust rows built in the browser.
  const keep = new Set(parsed.data.include);
  const rows = toTradeRows(parsed.data.trades, parsed.data.source)
    .rows.filter((row) => keep.has(row.import_fingerprint!));
  if (rows.length === 0) return { ok: false, error: "Tidak ada trade yang dipilih." };

  const accountId = await resolveAccount(supabase, parsed.data.account);
  if (!accountId) return { ok: false, error: "Akun trading tidak ditemukan atau gagal dibuat." };

  for (let attempt = 0; attempt < 2; attempt++) {
    const { data: version, error: versionError } = await supabase.from("trading_accounts")
      .select("trade_revision").eq("id", accountId).single();
    if (versionError) return { ok: false, error: "Penyimpanan impor belum siap. Admin perlu menjalankan migrasi 27 Oktober 2026; batch ini tidak disimpan." };
    const existing: Trade[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from("trades").select("*")
        .eq("account_id", accountId).order("id").range(from, from + 999);
      if (error) return { ok: false, error: "Riwayat akun gagal dibaca. Tidak ada trade batch ini yang disimpan." };
      existing.push(...data);
      if (data.length < 1000) break;
    }
    let plan;
    try {
      plan = planTradeImport(parsed.data.trades, parsed.data.source, parsed.data.include, existing);
    } catch (error) {
      if (error instanceof ImportConflictError) return { ok: false, error: error.message };
      console.error("Import reconciliation failed", error);
      return { ok: false, error: "Data impor tidak bisa dicocokkan dengan riwayat. Tidak ada data batch ini yang diubah." };
    }
    // Even a no-op plan must validate the account revision: another tab could
    // have deleted or changed those apparent duplicates after our read.
    const { error } = await supabase.rpc("apply_trade_import", {
      account: accountId,
      expected_revision: version.trade_revision ?? 0,
      changes: plan.changes as unknown as Json,
      removals: plan.removals as unknown as Json,
    });
    if (!error) {
      revalidatePath("/", "layout");
      return { ok: true, inserted: plan.inserted, updated: plan.updated, duplicates: plan.duplicates, accountId };
    }
    if (["40001", "40P01", "23505"].includes(error.code) && attempt === 0) continue;
    console.error("Saving reconciled imports failed", error);
    return { ok: false, error: ["PGRST202", "42883", "55000"].includes(error.code)
      ? "Penyimpanan impor perlu diperbarui oleh admin. Jalankan migrasi 27 Oktober 2026 terlebih dahulu; tidak ada trade batch ini yang diubah."
      : "Gagal menyimpan trade. Batch ini dibatalkan seluruhnya; silakan coba lagi." };
  }
  return { ok: false, error: "Riwayat berubah saat impor berlangsung. Coba lagi." };
}

type Supabase = Awaited<ReturnType<typeof requireUser>>["supabase"];

/** Returns the id of the chosen account, creating a new one when asked. */
async function resolveAccount(supabase: Supabase, choice: z.infer<typeof saveInput>["account"]): Promise<string | null> {
  if ("id" in choice) {
    // Row Level Security only returns the user's own accounts.
    const { data } = await supabase.from("trading_accounts").select("id").eq("id", choice.id).maybeSingle();
    return data?.id ?? null;
  }
  const draft = choice.new;
  if (draft.number) {
    // Reuse only the same login at the same broker; another broker gets its own account.
    const { data: sameNumber } = await supabase
      .from("trading_accounts")
      .select("id, broker")
      .eq("account_number", draft.number);
    const sameBroker = (sameNumber ?? []).find((a) => sameBrokerName(a.broker, draft.broker));
    if (sameBroker) return sameBroker.id;
  }
  const { data, error } = await supabase
    .from("trading_accounts")
    .insert({ name: draft.name, account_number: draft.number, broker: draft.broker, currency: draft.currency })
    .select("id")
    .single();
  if (error) console.error("Creating trading account failed", error);
  return data?.id ?? null;
}
