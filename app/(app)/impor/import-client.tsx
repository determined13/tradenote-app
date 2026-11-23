"use client";

import { FileSpreadsheet, ImagePlus, Loader2, ScanText, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { formatDateTime, formatMoney, formatNumber, pnlColor } from "@/lib/format";
import { currencyMismatch } from "@/lib/import/sanitize";
import type { AccountCurrency } from "@/lib/types/trade";
import { toAccountCurrency, type AccountRef, type AccountSuggestion, type NewAccountDraft } from "@/lib/import/accounts";
import { MAX_AI_IMAGES, MAX_IMAGES, MAX_REPORT_CHARS, MAX_UPLOAD_BYTES } from "@/lib/import/limits";
import { csvToRows, decodeText, fixXlsxEncoding, reportFileKind, rowsToText, type Cell } from "@/lib/import/report-file";
import { mt5HtmlReportText, readMt5SummaryReport, type Mt5SummaryReport } from "@/lib/import/mt5-html";
import { factsFromStatement, importQuality, type ImportQuality, type SourceFacts } from "@/lib/import/quality";
import { canCacheScreenshotRead, hashImage, mergeScreenshotReads, readCache, splitByImage, writeCache, type ScreenshotRead } from "@/lib/import/screenshot-cache";
import { buildSaveBatches } from "@/lib/import/save-batches";
import { parseStatement } from "@/lib/import/statement";
import { extractedTradeSchema, toTradeRows, withImportOccurrences, type ExtractedTrade, type ImportRow } from "@/lib/import/mt5";
import { bacaLaporan, bacaScreenshot, hitungDuplikat, sarankanAkun, simpanImpor, type ReadResult, type SaveConflict, type SaveResult } from "./actions";
import { ConflictPanel, defaultChoice, type ConflictChoice } from "./conflict-panel";
import { ImportQualityCard, type DuplicateState } from "./import-quality";
import { readScreenshotsWithOcr } from "./ocr";
import { useScreenshotCurrency } from "./currency-choice";

type Mode = "screenshot" | "broker_report";
type Picked = { id: string; file: File; url: string };

const dayFormat = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" });
const formatDay = (iso: string | undefined) => (iso ? dayFormat.format(new Date(iso)) : "–");

/** Trades saved by earlier attempts of one import, and the account they went to. */
type SavedTotals = { accountId: string | null; inserted: number; updated: number; replaced: number };
const NO_TOTALS: SavedTotals = { accountId: null, inserted: 0, updated: 0, replaced: 0 };

/** Rows shown in the preview table; the rest are saved too. */
const PREVIEW_LIMIT = 300;

export function ImportClient({ userScope }: { userScope: string }) {
  // MT5 html/XLSX reports are the main input: exact, instant and free. Screenshots are the fallback.
  const [mode, setMode] = useState<Mode>("broker_report");
  const [picked, setPicked] = useState<Picked[]>([]);
  const [report, setReport] = useState("");
  const [reportFile, setReportFile] = useState<string | null>(null);
  const [trades, setTrades] = useState<ExtractedTrade[] | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const [saved, setSaved] = useState<(Extract<SaveResult, { ok: true }> & { quality: ImportQuality | null; currency: AccountCurrency }) | null>(null);
  // Account currency of the screenshots (picked by the user, remembered in this browser) and of the last read.
  const [screenshotCurrency, setScreenshotCurrency] = useScreenshotCurrency();
  const [readCurrency, setReadCurrency] = useState<AccountCurrency | null>(null);
  // New trades that clash with saved ones, and what the user wants for each (replace or skip).
  // `partial`: some trades of this import were already saved before the clash.
  const [conflicts, setConflicts] = useState<{ list: SaveConflict[]; accountId?: string; partial: boolean } | null>(null);
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({});
  // While clashes are being resolved: the overwrites the user approved (new trade -> saved trade id)
  // and the clashes they skipped (new trade -> saved trade ids to keep), across every round.
  const session = useRef({ approved: new Map<string, string>(), skips: new Map<string, string[]>() });
  // Trades saved by earlier attempts of this import (a clash stops an attempt part-way), and where.
  const totals = useRef<SavedTotals>(NO_TOTALS);
  const [facts, setFacts] = useState<SourceFacts | null>(null);
  // Result of the duplicate check, tied to the rows and account it was made for.
  const [dupCheck, setDupCheck] = useState<{ rows: ImportRow[]; accountId: string; count: number | null } | null>(null);
  // Which account the import goes to: an account id, or "new" with a draft.
  const [accounts, setAccounts] = useState<AccountRef[]>([]);
  const [suggestion, setSuggestion] = useState<AccountSuggestion | null>(null);
  const [accountChoice, setAccountChoice] = useState<string>("new");
  const [draft, setDraft] = useState<NewAccountDraft>({ name: "Akun utama", number: null, broker: null, currency: "USD" });
  const [reading, startReading] = useTransition();
  const [saving, startSaving] = useTransition();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  // Seconds until the AI may be asked again after a failure (retrying at once burns quota).
  const [cooldown, setCooldown] = useState(0);
  // Screenshots of the last read that came from this browser's memory instead of the AI.
  const [fromMemory, setFromMemory] = useState(0);
  const [loadingFile, setLoadingFile] = useState(false);
  const revision = useRef(0);
  const saveLock = useRef(false);
  const busy = reading || saving || loadingFile;

  useEffect(() => () => { revision.current++; }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  const identifiedTrades = useMemo(() => trades ? withImportOccurrences(trades) : null, [trades]);
  const preview = useMemo(() => (identifiedTrades ? toTradeRows(identifiedTrades, mode) : null), [identifiedTrades, mode]);
  const selectedCount = preview ? preview.rows.filter((r) => !excluded.has(r.import_fingerprint!)).length : 0;
  // Amounts in the preview use the currency of the account the import goes to.
  const previewCurrency: AccountCurrency =
    accountChoice === "new" ? draft.currency : (accounts.find((a) => a.id === accountChoice)?.currency ?? draft.currency);
  const quality = useMemo(
    () => (preview?.rows.length && facts ? importQuality(preview, facts, preview.rows.length - selectedCount) : null),
    [preview, facts, selectedCount],
  );

  // Before saving, count how many of these trades the chosen account already has.
  useEffect(() => {
    if (!preview?.rows.length || accountChoice === "new") return;
    let live = true;
    const rows = preview.rows;
    const times = rows.map((r) => r.closed_at!).sort();
    hitungDuplikat({
      accountId: accountChoice,
      fingerprints: rows.map((r) => r.import_fingerprint!),
      from: times[0],
      to: times[times.length - 1],
    })
      .catch(() => null)
      .then((count) => {
        if (live) setDupCheck({ rows, accountId: accountChoice, count });
      });
    return () => {
      live = false;
    };
  }, [preview, accountChoice]);
  const duplicates: DuplicateState =
    accountChoice === "new"
      ? { status: "new" }
      : dupCheck && dupCheck.rows === preview?.rows && dupCheck.accountId === accountChoice
        ? dupCheck.count == null
          ? { status: "error" }
          : { status: "done", count: dupCheck.count }
        : { status: "checking" };

  const summary = useMemo(() => {
    if (!preview?.rows.length) return null;
    const kept = preview.rows.filter((r) => !excluded.has(r.import_fingerprint!));
    const times = kept.map((r) => r.closed_at!).sort();
    return {
      count: kept.length,
      pnl: Math.round(kept.reduce((s, r) => s + (r.pnl ?? 0), 0) * 100) / 100,
      from: formatDay(times[0]),
      to: formatDay(times.at(-1)),
    };
  }, [preview, excluded]);

  // Free preview image memory when files are removed or the page closes.
  const urls = useRef<string[]>([]);
  useEffect(() => {
    urls.current = picked.map((p) => p.url);
  }, [picked]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  function reset() {
    revision.current++;
    setTrades(null);
    setFacts(null);
    setExcluded(new Set());
    setMessage(null);
    setSaved(null);
    setFromMemory(0);
    setDupCheck(null);
    setProgress(null);
    endSession();
    totals.current = NO_TOTALS;
  }

  /** Closes the clash panel and forgets its choices. */
  function endSession() {
    setConflicts(null);
    setChoices({});
    session.current = { approved: new Map(), skips: new Map() };
  }

  function addFiles(files: FileList | File[]) {
    if (busy || saveLock.current) return;
    reset();
    const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
    const room = Math.max(MAX_IMAGES - picked.length, 0);
    setMessage(
      images.length > room ? { tone: "error", text: `Maksimal ${MAX_IMAGES} screenshot sekali proses.` } : null,
    );
    const added = images.slice(0, room).map((file) => ({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file) }));
    setPicked([...picked, ...added]);
  }

  function removeFile(id: string) {
    if (busy || saveLock.current) return;
    reset();
    setPicked((current) => {
      const gone = current.find((p) => p.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return current.filter((p) => p.id !== id);
    });
  }

  /**
   * `fresh`: ask the AI again even for screenshots read before.
   * `fromFile`: an uploaded report file, read only in the browser, never by the AI.
   */
  function read(reportText = report, fresh = false, fromFile = false) {
    if (reading || saveLock.current) return;
    reset();
    const current = revision.current;
    const selected = picked;
    const source = mode;
    startReading(async () => {
      try {
        const result = source === "screenshot" ? await readScreenshots(fresh, selected, current) : await readReport(reportText, !fromFile);
        if (revision.current !== current) return;
        if (!result.ok) {
          setMessage({ tone: "error", text: result.error });
          if (result.retryAfterSec) setCooldown(result.retryAfterSec);
          return;
        }
        setTrades(result.trades);
        setFacts(result.facts);
        setReadCurrency(result.detected.currency);
        setAccounts(result.accounts);
        setSuggestion(result.account);
        if (result.account.kind === "existing") {
          setAccountChoice(result.account.accountId);
        } else {
          const { name, number, broker, currency } = result.account;
          setAccountChoice("new");
          setDraft({ name, number, broker, currency });
        }
        // Skipped rows are listed in the quality summary; only the AI's own remark goes here.
        if (result.trades.length === 0) {
          const extra = [result.invalid ? `${result.invalid} baris tidak lengkap dilewati.` : "", result.note ?? ""].filter(Boolean);
          setMessage({ tone: "error", text: ["Tidak ada trade tertutup yang terbaca.", ...extra].join(" ") });
        } else if (result.note) {
          setMessage({ tone: "info", text: result.note });
        }
      } catch {
        if (revision.current === current) setMessage({ tone: "error", text: "Data belum bisa dibaca. Coba lagi, atau pilih file lain." });
      }
    });
  }

  /**
   * `resolution`: after a clash with saved trades, which new trades overwrite
   * which saved trade (by id), which new trades are skipped, which saved trades
   * must be kept, and the account the first attempt used.
   */
  function save(resolution?: {
    replace: ReadonlyMap<string, string>;
    skip: ReadonlySet<string>;
    keepIds: ReadonlySet<string>;
    accountId?: string;
  }) {
    if (!identifiedTrades || !preview || busy || saveLock.current) return;
    // Skipped clashes are left out of this save only; the table's ticks stay as the user set them.
    const skipped = new Set([...excluded, ...(resolution?.skip ?? [])]);
    const keep = new Set(preview.rows.map((r) => r.import_fingerprint!).filter((f) => !skipped.has(f)));
    if (keep.size === 0) {
      endSession();
      setMessage({ tone: "info", text: "Semua trade yang bentrok dilewati, jadi tidak ada yang disimpan. Trade lama tetap dipakai." });
      return;
    }
    const prepared = buildSaveBatches(identifiedTrades, mode, keep);
    if (!prepared.ok) {
      setMessage({ tone: "error", text: prepared.error });
      return;
    }
    saveLock.current = true;
    const current = revision.current;
    // The saved card describes what was saved, so skipped clashes count as left out.
    const qualityAtSave = preview.rows.length && facts ? importQuality(preview, facts, preview.rows.length - keep.size) : quality;
    // Counts carried from earlier attempts only apply to the same destination account.
    const destination = resolution?.accountId ?? (accountChoice === "new" ? null : accountChoice);
    const earlier = totals.current.accountId && totals.current.accountId === destination ? { ...totals.current } : NO_TOTALS;
    startSaving(async () => {
      let account: { id: string } | { new: NewAccountDraft } = resolution?.accountId
        ? { id: resolution.accountId }
        : accountChoice === "new" ? { new: draft } : { id: accountChoice };
      let inserted = 0;
      let duplicates = 0;
      let updated = 0;
      let replaced = 0;
      let accountId = "";
      try {
        setProgress({ done: 0, total: keep.size });
        for (const batch of prepared.batches) {
          if (revision.current !== current) return;
          const replace = resolution
            ? batch.include.flatMap((fingerprint) => {
                const oldId = resolution.replace.get(fingerprint);
                return oldId ? [{ fingerprint, oldId }] : [];
              })
            : [];
          const result = await simpanImpor({
            source: mode, trades: batch.trades, include: batch.include, account, replace, keep: [...(resolution?.keepIds ?? [])],
          });
          if (revision.current !== current) return;
          if (!result.ok && result.conflicts?.some((c) => c.old.length > 0)) {
            // Show the clashes with saved trades, with a choice for each, instead of a dead end.
            totals.current = {
              accountId: result.accountId ?? (accountId || earlier.accountId || destination || null),
              inserted: earlier.inserted + inserted, updated: earlier.updated + updated, replaced: earlier.replaced + replaced,
            };
            const partial = totals.current.inserted + totals.current.updated > 0;
            const list = result.conflicts;
            setProgress(null);
            setConflicts({ list, accountId: result.accountId, partial });
            // Keep earlier choices; new clashes get the suggested one; a clash that cannot be replaced is skipped.
            setChoices((previous) => {
              const next = { ...previous };
              list.forEach((c, index) => {
                if (!c.replaceable) next[c.fingerprint] = "skip";
                else if (!(c.fingerprint in next)) next[c.fingerprint] = defaultChoice(c, mode, index);
              });
              return next;
            });
            setMessage(partial ? { tone: "info", text: `${totals.current.inserted + totals.current.updated} trade sudah tersimpan; sisanya menunggu pilihanmu di bawah.` } : null);
            return;
          }
          if (!result.ok) {
            totals.current = {
              accountId: result.accountId ?? (accountId || earlier.accountId || destination || null),
              inserted: earlier.inserted + inserted, updated: earlier.updated + updated, replaced: earlier.replaced + replaced,
            };
            setProgress(null);
            endSession();
            setMessage({
              tone: "error",
              text: inserted + updated ? `${result.error} ${inserted + updated} trade sudah tersimpan atau diperbarui sebelum gagal; impor ulang aman (tidak dobel).` : result.error,
            });
            return;
          }
          // The first batch creates the account if needed; the rest go to the same one.
          accountId = result.accountId;
          account = { id: accountId };
          inserted += result.inserted;
          duplicates += result.duplicates;
          updated += result.updated;
          replaced += result.replaced;
          setProgress({ done: Math.min(inserted + updated + duplicates, keep.size), total: keep.size });
        }
        setProgress(null);
        // Trades saved by an earlier attempt come back as duplicates now: count them as saved, not as duplicates.
        setSaved({
          ok: true,
          inserted: earlier.inserted + inserted,
          updated: earlier.updated + updated,
          replaced: earlier.replaced + replaced,
          duplicates: Math.max(0, duplicates - earlier.inserted - earlier.updated),
          accountId,
          quality: qualityAtSave,
          currency: previewCurrency,
        });
        totals.current = NO_TOTALS;
        endSession();
        setTrades(null);
        setFacts(null);
        setDupCheck(null);
        setFromMemory(0);
        for (const image of picked) URL.revokeObjectURL(image.url);
        setPicked([]);
        setReport("");
        setReportFile(null);
        setMessage(null);
      } catch {
        totals.current = {
          accountId: accountId || earlier.accountId || destination || null,
          inserted: earlier.inserted + inserted, updated: earlier.updated + updated, replaced: earlier.replaced + replaced,
        };
        // If the clash panel is still open, it must no longer say nothing was changed.
        if (totals.current.inserted + totals.current.updated > 0) setConflicts((c) => c && { ...c, partial: true });
        if (revision.current === current) setMessage({ tone: "error", text: `${inserted + updated ? `${inserted + updated} trade sudah tersimpan atau diperbarui. ` : ""}Penyimpanan terputus. Coba simpan lagi; trade yang sudah ada tidak digandakan.` });
      } finally {
        saveLock.current = false;
        if (revision.current === current) setProgress(null);
      }
    });
  }

  const canRead = mode === "screenshot" ? picked.length > 0 : report.trim().length >= 20;

  /**
   * Screenshots read before in this browser are taken from memory; only new
   * ones go to the AI. Account and quality context travel with cached reads.
   */
  async function readScreenshots(fresh: boolean, selected: Picked[], current: number): Promise<ReadResult> {
    const hashes = await Promise.all(selected.map((p) => hashImage(p.file).catch(() => "")));
    const saved = readCache(userScope);
    const cache = fresh ? {} : saved;
    // A screenshot remembered under another account currency is read again.
    const currency = screenshotCurrency;
    const cached = selected.map((_, i) => {
      const entry = hashes[i] ? cache[hashes[i]] ?? null : null;
      return entry && entry.detected.currency === currency ? entry : null;
    });
    const known = cached.map((entry) => entry?.trades ?? null);
    const todo = selected.map((p, i) => ({ p, i, hash: hashes[i] })).filter((x) => !known[x.i]);

    // New screenshots go to the AI in small groups. When the AI is not set up,
    // rate limited or failing, they are read by the local OCR instead.
    const reads: ScreenshotRead[] = [];
    let unplaced: ExtractedTrade[] = [];
    let skipAi = cooldown > 0;
    let ocrCount = 0;
    for (let start = 0; start < todo.length; start += MAX_AI_IMAGES) {
      const group = todo.slice(start, start + MAX_AI_IMAGES);
      let result: Extract<ReadResult, { ok: true }> | null = null;
      if (!skipAi) {
        const form = new FormData();
        form.append("accountCurrency", currency);
        let total = 0;
        for (const { p } of group) {
          const image = await shrinkImage(p.file);
          total += image.size;
          form.append("images", image, p.file.name);
        }
        const answer = total > MAX_UPLOAD_BYTES ? null : await bacaScreenshot(form).catch(() => null);
        // A lone screenshot needs no numbering from the AI.
        if (answer?.ok) result = group.length === 1 ? { ...answer, trades: answer.trades.map((t) => ({ ...t, image: 1 })) } : answer;
        else if (answer && !answer.useOcr) return answer;
        else {
          skipAi = true;
          if (answer?.retryAfterSec && revision.current === current) setCooldown(answer.retryAfterSec);
        }
      }
      // An answer without any trade may be a miss: let the OCR below look at the same screenshots.
      if (result && result.trades.length > 0) {
        reads.push(result);
        // Remember each screenshot's trades, numbered by the AI as image 1, 2, … of this request.
        const split = splitByImage(result.trades, group.length);
        if (split) {
          group.forEach((x, k) => (known[x.i] = split[k]));
          if (canCacheScreenshotRead(result)) {
            writeCache(userScope, Object.fromEntries(group.flatMap((x, k) => x.hash && split[k].length ? [[x.hash, { ...result, trades: split[k] }]] : [])));
          }
        } else {
          unplaced = [...unplaced, ...result.trades.map((t) => ({ ...t, image: t.image && t.image <= group.length ? group[t.image - 1].i + 1 : null }))];
        }
        continue;
      }
      // OCR reads are not remembered, so the AI gets another chance next time.
      let local: ScreenshotRead[];
      try {
        local = await readScreenshotsWithOcr(group.map((x) => x.p.file), currency);
      } catch {
        return { ok: false, error: "Pembaca OCR lokal gagal dimuat. Cek koneksi internet lalu coba lagi, atau impor file laporan MT5." };
      }
      group.forEach((x, k) => {
        // After "Baca ulang", an earlier AI read of this screenshot still beats OCR.
        const prior = x.hash ? saved[x.hash] : undefined;
        const earlier = prior && prior.detected.currency === currency ? prior : undefined;
        known[x.i] = (earlier ?? local[k]).trades;
        reads.push(earlier ?? local[k]);
        if (!earlier) ocrCount++;
      });
    }

    // Number screenshots by their place in the picked list, so twins in one image stay apart.
    const trades = [...known.flatMap((list, i) => (list ?? []).map((t) => ({ ...t, image: i + 1 }))), ...unplaced];
    const metadata = mergeScreenshotReads([...cached.filter((entry): entry is NonNullable<typeof entry> => entry !== null), ...reads]);
    if (!metadata) return { ok: false, error: "Screenshot menunjukkan akun, broker, atau mata uang yang berbeda. Impor tiap akun secara terpisah." };
    const remembered = selected.length - todo.length;
    if (revision.current === current) setFromMemory(remembered);
    const suggested = await sarankanAkun({ detected: metadata.detected, symbols: [...new Set(trades.map((t) => t.symbol))] });
    return {
      ok: true,
      trades,
      invalid: metadata.invalid,
      note: [
        metadata.note,
        ocrCount
          ? `${ocrCount === selected.length ? "Semua" : ocrCount} screenshot dibaca dengan OCR lokal (tanpa AI). OCR kurang teliti: cek simbol, lot, harga, waktu dan profit tiap baris sebelum menyimpan.`
          : null,
        mismatchNote(currencyMismatch(trades, currency)),
      ].filter(Boolean).join(" ") || null,
      detected: metadata.detected,
      account: suggested.account,
      accounts: suggested.accounts,
      facts: metadata.facts,
    };
  }

  /**
   * Standard MT5 / broker tables are read right here in the browser (fast,
   * exact, any size). Only pasted text in an unknown format may go to the AI
   * on the server; uploaded files never do.
   */
  async function readReport(text: string, allowAi = true): Promise<ReadResult> {
    const statement = parseStatement(text);
    if (statement) {
      const valid = statement.trades.flatMap((t) => {
        const parsed = extractedTradeSchema.safeParse(t);
        return parsed.success ? [parsed.data] : [];
      });
      const detected = { number: statement.accountNumber, currency: toAccountCurrency(statement.currency), broker: statement.broker };
      const { account, accounts } = await sarankanAkun({
        detected,
        symbols: [...new Set(valid.map((t) => t.symbol))],
      });
      const invalid = statement.trades.length - valid.length;
      // EUR, GBP and others are read fine, but accounts support IDR, USD and USC only.
      const note = statement.currency && !detected.currency
        ? `Laporan memakai mata uang ${statement.currency}, yang belum didukung. Pilih akun tujuan dan mata uangnya secara manual.`
        : null;
      return { ok: true, trades: valid, invalid, note, detected, account, accounts, facts: factsFromStatement(statement, invalid) };
    }
    if (!allowAi) {
      return {
        ok: false,
        error: "File ini tidak berisi tabel Positions atau Deals dari laporan History MT5. Export ulang laporan History dari MT5 (format HTML atau XLSX), lalu upload file itu.",
      };
    }
    if (text.length > MAX_REPORT_CHARS) {
      return { ok: false, error: "Format laporan tidak dikenali. Pakai laporan History dari MT5 (Positions atau Deals)." };
    }
    return bacaLaporan(text);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="inline-flex w-fit rounded-lg border border-border bg-surface p-1 text-sm">
        {(
          [
            ["broker_report", "Laporan MT5"],
            ["screenshot", "Screenshot MT5 HP"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            disabled={busy}
            onClick={() => {
              if (busy || saveLock.current) return;
              setMode(value);
              reset();
            }}
            className={`rounded-md px-3 py-1.5 transition ${mode === value ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "screenshot" ? (
        <div className="flex flex-col gap-3">
          <CurrencyToggle value={screenshotCurrency} onChange={setScreenshotCurrency} disabled={busy} />
          <Dropzone picked={picked} onAdd={addFiles} onRemove={removeFile} disabled={busy} />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <ExportSteps />
          <ReportFileButton
            disabled={busy}
            onStart={reset}
            onLoadingChange={setLoadingFile}
            onText={(text, name) => {
              if (saveLock.current) return;
              setReport(text);
              setReportFile(name);
              read(text, false, true);
            }}
            onError={(text) => setMessage({ tone: "error", text })}
          />
          {reportFile && <p className="text-xs text-muted">Dari file: {reportFile}</p>}
          <details className="group text-sm" open={report.length > 0 && !reportFile}>
            <summary className="cursor-pointer text-muted hover:text-foreground">Atau paste teks laporan (email laporan harian broker)</summary>
            <div className="mt-2">
          <textarea
            disabled={busy}
            value={report}
            onChange={(e) => {
              if (busy || saveLock.current) return;
              reset();
              setReport(e.target.value);
              setReportFile(null);
            }}
            rows={10}
            placeholder="…atau paste isi email laporan harian / statement MT5 dari broker di sini"
            className="input min-h-48 font-mono text-sm"
          />
            </div>
          </details>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {/* An uploaded file is read at once; the button is for screenshots and pasted text. */}
        {(mode === "screenshot" || (!reportFile && report.trim().length > 0)) && (
          <button type="button" onClick={() => read()} disabled={!canRead || busy} className="btn-primary">
            {reading ? <Loader2 className="size-4 animate-spin" /> : <ScanText className="size-4" />}
            {reading ? "Sedang membaca…" : mode === "screenshot" ? "Baca screenshot" : "Baca teks laporan"}
          </button>
        )}
        {mode === "screenshot" && picked.length > 0 && !reading && (
          <span className="text-sm text-muted">
            {picked.length} screenshot · trade yang muncul di beberapa screenshot hanya disimpan sekali
          </span>
        )}
      </div>

      {message && (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className={`rounded-lg border px-3 py-2 text-sm ${message.tone === "error" ? "border-loss/30 bg-loss/10 text-loss" : "border-accent/30 bg-accent/10 text-accent"}`}
        >
          {message.text}
        </p>
      )}

      {fromMemory > 0 && !reading && (
        <p role="status" className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
          {fromMemory === picked.length ? "Semua" : fromMemory} screenshot sudah pernah dibaca di browser ini, jadi diambil dari memori tanpa memakai kuota AI.
          {cooldown === 0 && (
            <button type="button" disabled={busy} onClick={() => read(report, true)} className="text-accent hover:underline">
              Baca ulang dengan AI
            </button>
          )}
        </p>
      )}

      {saved && (
        <div role="status" className="card flex flex-wrap items-center justify-between gap-3 border-profit/30 p-4">
          <p className="text-sm">
            <span className="font-semibold text-profit">{saved.inserted} trade tersimpan.</span>
            {saved.replaced > 0 && (
              <span className="text-muted"> {saved.replaced} trade lama diperbarui dengan hasil baca baru (versi lamanya tersimpan di arsip impor).</span>
            )}
            {saved.updated - saved.replaced > 0 && (
              <span className="text-profit"> {saved.updated - saved.replaced} trade diperbarui dari laporan yang lebih lengkap.</span>
            )}
            {saved.duplicates > 0 && <span className="text-muted"> {saved.duplicates} sudah ada sebelumnya, dilewati.</span>}
            {saved.quality && <span className="text-muted"> {savedQualityText(saved.quality, saved.currency)}</span>}
          </p>
          <Link href={`/?akun=${saved.accountId}`} className="btn-ghost text-sm">
            Lihat dashboard
          </Link>
        </div>
      )}

      {preview && preview.rows.length > 0 && (
        <section className="card overflow-hidden">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div>
              <h2 className="font-semibold">Cek dulu sebelum disimpan</h2>
              <p className="text-sm text-muted">
                {summary &&
                  `${summary.count} trade · ${summary.from} – ${summary.to} · P&L ${formatMoney(summary.pnl, previewCurrency, { sign: true })}. `}
                Hapus centang untuk trade yang salah baca.
              </p>
            </div>
            <button type="button" onClick={() => save()} disabled={busy || selectedCount === 0 || conflicts != null} className="btn-primary">
              {saving && <Loader2 className="size-4 animate-spin" />}
              {progress ? `Menyimpan ${progress.done} / ${progress.total}…` : `Simpan ${selectedCount} trade`}
            </button>
          </header>
          {conflicts && (
            <ConflictPanel
              conflicts={conflicts.list}
              choices={choices}
              currency={previewCurrency}
              busy={busy}
              partial={conflicts.partial}
              onChoice={(fingerprint, choice) => setChoices((current) => ({ ...current, [fingerprint]: choice }))}
              onAll={(choice) =>
                setChoices((current) => ({
                  ...current,
                  ...Object.fromEntries(conflicts.list.map((c) => [c.fingerprint, c.replaceable ? choice : "skip"])),
                }))
              }
              onCancel={() => {
                const savedBefore = totals.current.inserted + totals.current.updated;
                endSession();
                setMessage(savedBefore
                  ? { tone: "info", text: `${savedBefore} trade dari impor ini sudah tersimpan ke akun tujuan tadi; sisanya belum disimpan.` }
                  : null);
              }}
              onSubmit={() => {
                // Record this round's choices in the session: an approval names the clash's own target;
                // a skip keeps every saved trade listed under it.
                const { approved, skips } = session.current;
                for (const c of conflicts.list) {
                  if (c.replaceable && c.target?.id && choices[c.fingerprint] === "replace") {
                    approved.set(c.fingerprint, c.target.id);
                    skips.delete(c.fingerprint);
                  } else {
                    approved.delete(c.fingerprint);
                    skips.set(c.fingerprint, c.old.flatMap((o) => (o.id ? [o.id] : [])));
                  }
                }
                const targets = new Set(approved.values());
                const keepIds = new Set([...skips.values()].flat().filter((id) => !targets.has(id)));
                save({ replace: new Map(approved), skip: new Set(skips.keys()), keepIds, accountId: conflicts.accountId });
              }}
            />
          )}
          <AccountPicker
            disabled={busy || conflicts != null}
            accounts={accounts}
            suggestion={suggestion}
            choice={accountChoice}
            onChoice={setAccountChoice}
            draft={draft}
            onDraft={setDraft}
          />
          {readCurrency && readCurrency !== previewCurrency && (
            <p role="alert" className="border-b border-border bg-warn/10 px-4 py-2 text-sm text-warn">
              {mode === "screenshot"
                ? `Screenshot dibaca sebagai akun ${readCurrency}, tapi akun tujuan memakai ${previewCurrency}. Pilih akun ${readCurrency}, atau ganti pilihan mata uang di atas lalu baca ulang.`
                : `Laporan ini dari akun ${readCurrency}, tapi akun tujuan memakai ${previewCurrency}. Pilih akun ${readCurrency} supaya angka tampil dengan mata uang yang benar.`}
            </p>
          )}
          {quality && <ImportQualityCard quality={quality} duplicates={duplicates} screenshot={mode === "screenshot"} currency={previewCurrency} />}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  <th className="w-10 px-4 py-2" />
                  <th className="px-2 py-2 font-medium">Tutup</th>
                  <th className="px-2 py-2 font-medium">Simbol</th>
                  <th className="px-2 py-2 font-medium">Arah</th>
                  <th className="px-2 py-2 text-right font-medium">Lot</th>
                  <th className="px-2 py-2 text-right font-medium">Entry → Exit</th>
                  <th className="px-4 py-2 text-right font-medium">P&amp;L net</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.slice(0, PREVIEW_LIMIT).map((row) => {
                  const key = row.import_fingerprint!;
                  const on = !excluded.has(key);
                  return (
                    <tr key={key} className={`border-b border-border/60 last:border-0 ${on ? "" : "opacity-40"}`}>
                      <td className="px-4 py-2">
                        <input
                          type="checkbox"
                          disabled={busy || conflicts != null}
                          checked={on}
                          aria-label={`Simpan ${row.symbol} ${formatDateTime(row.closed_at)}`}
                          onChange={() =>
                            setExcluded((s) => {
                              const next = new Set(s);
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            })
                          }
                          className="size-4 accent-[var(--profit)]"
                        />
                      </td>
                      <td className="px-2 py-2 text-muted">{formatDateTime(row.closed_at)}</td>
                      <td className="px-2 py-2 font-medium">{row.symbol}</td>
                      <td className={`px-2 py-2 ${row.direction === "long" ? "text-profit" : "text-loss"}`}>
                        {row.direction === "long" ? "Buy" : "Sell"}
                      </td>
                      <td className="num px-2 py-2 text-right">{formatNumber(row.quantity)}</td>
                      <td className="num px-2 py-2 text-right text-muted">
                        {formatNumber(row.entry_price, 5)} → {formatNumber(row.exit_price, 5)}
                      </td>
                      <td className={`num px-4 py-2 text-right font-medium ${pnlColor(row.pnl)}`}>
                        {formatMoney(row.pnl, previewCurrency, { sign: true })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {preview.rows.length > PREVIEW_LIMIT && (
            <p className="border-t border-border px-4 py-3 text-sm text-muted">
              Menampilkan {PREVIEW_LIMIT} dari {preview.rows.length} trade. Semua trade yang tidak dihapus centangnya ikut disimpan.
            </p>
          )}
        </section>
      )}
    </div>
  );
}

/** Warns when the profits read do not fit the account currency picked. */
function mismatchNote(kind: ReturnType<typeof currencyMismatch>): string | null {
  if (kind === "looks_rupiah") return "Profit per lot terlihat seperti Rupiah. Kalau akun ini akun Rupiah, pilih IDR lalu baca ulang.";
  if (kind === "looks_not_rupiah") return "Profit per lot terlihat terlalu kecil untuk akun Rupiah. Kalau akun ini akun dolar atau cent, pilih USD/USC lalu baca ulang.";
  return null;
}

const CURRENCY_CHOICES = [
  ["IDR", "IDR · Rupiah"],
  ["USD", "USD · Dollar"],
  ["USC", "USC · Cent"],
] as const;

/** Account currency of the screenshots: decides how amounts such as "150 000" or "150.000" are read. */
function CurrencyToggle({ value, onChange, disabled }: { value: AccountCurrency; onChange: (c: AccountCurrency) => void; disabled: boolean }) {
  return (
    <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      <legend className="sr-only">Mata uang akun di screenshot</legend>
      <span aria-hidden className="text-muted">Mata uang akun di screenshot:</span>
      <div className="inline-flex rounded-lg border border-border bg-surface p-1">
        {CURRENCY_CHOICES.map(([code, label]) => (
          <button
            key={code}
            type="button"
            disabled={disabled}
            aria-pressed={value === code}
            onClick={() => onChange(code)}
            className={`rounded-md px-3 py-1.5 transition ${value === code ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}
          >
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** One line about what was left out, for the saved message. */
function savedQualityText(q: ImportQuality, currency: AccountCurrency) {
  const skipped = q.skipped.reduce((s, l) => s + l.count, 0);
  return [
    skipped ? `${skipped} dilewati saat dibaca.` : "",
    q.total ? (q.total.matches === true ? "Total cocok dengan laporan." : q.total.matches === false ? `Total beda ${formatMoney(q.total.diff, currency, { sign: true })} dari laporan.` : "Total laporan belum bisa dibandingkan karena dasar perhitungannya tidak diketahui.") : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Explains the MT5 phone summary report and where to get trade-by-trade data instead. */
function summaryMessage(r: Mt5SummaryReport): string {
  const facts = [
    r.account ? `akun ${r.account}` : null,
    r.currency,
    r.trades != null ? `${r.trades} trade` : null,
    r.net != null ? `net ${r.net.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null,
  ].filter(Boolean).join(", ");
  return (
    `File ini laporan ringkasan dari menu Reports di MT5 HP${facts ? ` (${facts})` : ""}. Isinya hanya total per hari, per bulan dan per simbol, ` +
    "tanpa daftar trade satu per satu, jadi tidak bisa dipakai untuk jurnal dan deteksi revenge/FOMO. " +
    "Pakai salah satu ini: laporan History dari MT5 PC (klik kanan tab History → Report → HTML atau Excel), " +
    "email laporan harian dari broker (paste di kotak teks), atau screenshot tab History di MT5 HP."
  );
}

/** Where to get a trade-by-trade MT5 report. The phone app's "Reports" menu only gives totals. */
function ExportSteps() {
  return (
    <ol className="list-decimal space-y-1 rounded-lg border border-border bg-surface-2/40 py-3 pl-8 pr-4 text-sm text-muted marker:text-foreground">
      <li>
        Di <span className="text-foreground">MT5 PC</span>, buka tab <span className="text-foreground">History</span>, pilih periode, lalu klik
        kanan → <span className="text-foreground">Report</span> → <span className="text-foreground">HTML</span> (atau Excel).
      </li>
      <li>Upload file itu di sini. Dibaca langsung di perangkatmu, tanpa AI dan tanpa kuota; mata uang akun terdeteksi otomatis.</li>
      <li>
        Hanya punya HP? Paste <span className="text-foreground">email laporan harian broker</span> di kotak teks di bawah, atau pakai tab
        Screenshot.
      </li>
      <li className="-ml-4 list-none text-xs">
        Menu Reports di MT5 HP hanya berisi ringkasan (total per hari dan per simbol), bukan daftar trade, jadi tidak bisa diimpor.
      </li>
    </ol>
  );
}

/** Reads XLSX, HTML, CSV or TXT reports from MT5 PC in the browser and returns table text. */
function ReportFileButton({
  disabled,
  onStart,
  onLoadingChange,
  onText,
  onError,
}: {
  disabled: boolean;
  onStart: () => void;
  onLoadingChange: (loading: boolean) => void;
  onText: (text: string, fileName: string) => void;
  onError: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const fileRequest = useRef(0);
  const fileLoading = useRef(false);
  useEffect(() => () => { fileRequest.current++; }, []);

  async function load(file: File) {
    if (disabled || fileLoading.current) return;
    const current = ++fileRequest.current;
    onStart();
    const kind = reportFileKind(file.name);
    if (!kind) return onError("Format file belum didukung. Pakai XLSX, HTML, CSV atau TXT dari MT5.");
    if (file.size > 15 * 1024 * 1024) return onError("File terlalu besar (maks 15 MB). Export periode yang lebih pendek.");
    fileLoading.current = true;
    setLoading(true);
    onLoadingChange(true);
    try {
      let text: string;
      let raw = "";
      if (kind === "xlsx") {
        const { default: readXlsxFile } = await import("read-excel-file/browser");
        const fixed = fixXlsxEncoding(new Uint8Array(await file.arrayBuffer()));
        const sheets = await readXlsxFile(new Blob([fixed as BlobPart]));
        text = sheets.map((sheet) => rowsToText(sheet.data as Cell[][])).join("\n\n");
      } else {
        raw = decodeText(new Uint8Array(await file.arrayBuffer()));
        text = kind === "html" ? mt5HtmlReportText(raw) : kind === "csv" ? rowsToText(csvToRows(raw)) : raw;
      }
      if (fileRequest.current !== current) return;
      // The MT5 phone "Reports" export: totals only, no trades to import.
      const summary = kind === "html" && !parseStatement(text) ? readMt5SummaryReport(raw) : null;
      if (summary) return onError(summaryMessage(summary));
      if (text.trim().length < 20) return onError("File kosong atau tidak berisi tabel trade.");
      onText(text, file.name);
    } catch (error) {
      console.error(error);
      if (fileRequest.current === current) onError("File tidak bisa dibaca. Pastikan ini laporan yang di-export dari MT5.");
    } finally {
      fileLoading.current = false;
      if (fileRequest.current === current) {
        setLoading(false);
        onLoadingChange(false);
      }
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled || loading}
        onClick={() => input.current?.click()}
        className="flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border px-4 py-6 text-sm hover:border-muted"
      >
        {loading ? <Loader2 className="size-5 animate-spin text-muted" /> : <FileSpreadsheet className="size-5 text-muted" />}
        <span>
          <span className="font-medium">Upload laporan History MT5</span>
          <span className="text-muted"> · HTML, XLSX atau CSV</span>
        </span>
      </button>
      <input
        ref={input}
        type="file"
        accept=".xlsx,.html,.htm,.csv,.txt,.tsv"
        disabled={disabled || loading}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void load(file);
          e.target.value = "";
        }}
      />
    </>
  );
}

const CURRENCY_OPTIONS = [
  ["USD", "USD (standar)"],
  ["USC", "USC (cent)"],
  ["IDR", "IDR (Rupiah)"],
] as const;

/** Where the import is saved: an existing account, or a new one. */
function AccountPicker({
  disabled,
  accounts,
  suggestion,
  choice,
  onChoice,
  draft,
  onDraft,
}: {
  disabled: boolean;
  accounts: AccountRef[];
  suggestion: AccountSuggestion | null;
  choice: string;
  onChoice: (choice: string) => void;
  draft: NewAccountDraft;
  onDraft: (draft: NewAccountDraft) => void;
}) {
  const suggestedId = suggestion?.kind === "existing" ? suggestion.accountId : "new";
  return (
    <div className="flex flex-col gap-3 border-b border-border bg-surface-2/40 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-56 flex-1 flex-col gap-1">
          <span className="text-xs text-muted">Simpan ke akun</span>
          <select disabled={disabled} value={choice} onChange={(e) => onChoice(e.target.value)} className="input">
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.currency}
                {a.account_number ? ` · ${a.account_number}` : ""}
              </option>
            ))}
            <option value="new">+ Akun baru{choice === "new" ? `: ${draft.name}` : ""}</option>
          </select>
        </label>
        {choice === "new" && (
          <>
            <label className="flex min-w-48 flex-1 flex-col gap-1">
              <span className="text-xs text-muted">Nama akun</span>
              <input disabled={disabled} value={draft.name} maxLength={60} onChange={(e) => onDraft({ ...draft, name: e.target.value })} className="input" />
            </label>
            <label className="flex w-40 flex-col gap-1">
              <span className="text-xs text-muted">Mata uang</span>
              <select
                disabled={disabled}
                value={draft.currency}
                onChange={(e) => onDraft({ ...draft, currency: e.target.value as NewAccountDraft["currency"] })}
                className="input"
              >
                {CURRENCY_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      {suggestion && (
        <p className="text-xs text-muted">
          {choice === suggestedId ? "Dipilih otomatis: " : "Saran otomatis: "}
          {suggestion.reason}
        </p>
      )}
    </div>
  );
}

function Dropzone({
  picked,
  onAdd,
  onRemove,
  disabled,
}: {
  picked: Picked[];
  onAdd: (files: FileList | File[]) => void;
  onRemove: (id: string) => void;
  disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  // Paste screenshots straight from the clipboard.
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      if (disabled) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) onAdd(files);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [onAdd, disabled]);

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!disabled) onAdd(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 text-center transition ${over ? "border-profit bg-profit/5" : "border-border hover:border-muted"}`}
      >
        <ImagePlus className="size-8 text-muted" />
        <span className="font-medium">Tarik screenshot History MT5 ke sini, atau klik untuk pilih</span>
        <span className="text-sm text-muted">Bisa banyak sekaligus (maks {MAX_IMAGES}). Bisa juga paste dengan Ctrl/⌘+V.</span>
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        disabled={disabled}
        hidden
        onChange={(e) => {
          if (e.target.files) onAdd(e.target.files);
          e.target.value = "";
        }}
      />

      {picked.length > 0 && (
        <ul className="flex flex-wrap gap-3">
          {picked.map((p) => (
            <li key={p.id} className="group relative">
              {/* eslint-disable-next-line @next/next/no-img-element -- local blob preview */}
              <img src={p.url} alt={p.file.name} className="h-32 w-20 rounded-lg border border-border object-cover object-top" />
              <button
                type="button"
                disabled={disabled}
                onClick={() => onRemove(p.id)}
                aria-label={`Hapus ${p.file.name}`}
                className="absolute -right-2 -top-2 rounded-full border border-border bg-surface p-1 text-muted hover:text-loss"
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              disabled={disabled}
              onClick={() => picked.forEach((p) => onRemove(p.id))}
              className="flex h-32 w-20 flex-col items-center justify-center gap-1 rounded-lg border border-border text-xs text-muted hover:text-loss"
            >
              <Trash2 className="size-4" />
              Hapus semua
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}

/**
 * Resize to at most 1600px on the long side and re-encode as JPEG, so uploads
 * stay small (a phone screenshot ends up around 150–300 KB, still readable for the AI).
 */
async function shrinkImage(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}
