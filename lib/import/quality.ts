// How complete an import is: what was read, what was skipped and why, what
// the source does not show, and whether the total matches the report.
// Pure functions, shared by the browser preview and the tests.

import type { ImportResult } from "./mt5";
import type { ReportedTotalKind, StatementResult } from "./statement";

/** What the reader knows about its source, beyond the trades themselves. */
export type SourceFacts = {
  kind: "screenshot" | "positions" | "deals" | "ai_report";
  /** Rows dropped because a field could not be read. */
  invalid: number;
  /** Closes whose open is not in the report (opened before its period). */
  unmatched: number;
  /** Deals of a kind not rebuilt ("in/out" netting reversals). */
  unsupported: number;
  /** The total the report prints, when it prints one. */
  reportedNet: number | null;
  reportedTotalKind?: ReportedTotalKind;
};

export function factsFromStatement(statement: StatementResult, invalid: number): SourceFacts {
  return {
    kind: statement.format,
    invalid: statement.invalid + invalid,
    unmatched: statement.unmatched,
    unsupported: statement.unsupported,
    reportedNet: statement.reportedNet,
    reportedTotalKind: statement.reportedTotalKind,
  };
}

export type QualityLine = { count: number; text: string };

export type ImportQuality = {
  /** Usable closed trades read from the source. */
  read: number;
  /** Of those, the ones still ticked in the preview. */
  selected: number;
  /** Not imported, with why. */
  skipped: QualityLine[];
  /** Imported, but the source does not show this. */
  unknown: QualityLine[];
  /** Same trade read twice, kept once. */
  merged: number;
  /** Report total against the trades read; null when the source prints none. */
  total: { reported: number; read: number; diff: number; kind: ReportedTotalKind; matches: boolean | null } | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

const SL_UNKNOWN: Record<SourceFacts["kind"], string> = {
  deals: "SL tidak ada di laporan Deals, jadi tidak dinilai soal SL",
  positions: "SL tidak ada di laporan, jadi tidak dinilai soal SL",
  ai_report: "SL tidak ada di laporan, jadi tidak dinilai soal SL",
  screenshot: "SL tidak terlihat di screenshot, jadi tidak dinilai soal SL",
};

export function importQuality(preview: ImportResult, facts: SourceFacts, excluded: number): ImportQuality {
  const { rows } = preview;
  const skipped: QualityLine[] = [];
  const add = (list: QualityLine[], count: number, text: string) => {
    if (count > 0) list.push({ count, text });
  };

  add(skipped, facts.invalid, "baris tidak lengkap (harga, lot atau simbol tidak terbaca)");
  const reasons = new Map<string, number>();
  for (const r of preview.rejected) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
  for (const [reason, count] of reasons) add(skipped, count, reason.charAt(0).toLowerCase() + reason.slice(1));
  add(skipped, facts.unmatched, "penutupan yang belum bisa dipasangkan dengan posisi pembuka di laporan ini");
  add(skipped, facts.unsupported, "deal yang identitas atau perubahan posisinya belum bisa dipastikan");
  add(skipped, excluded, "centangnya kamu hapus");

  const unknown: QualityLine[] = [];
  add(unknown, rows.filter((r) => r.tags?.includes("sl-unknown")).length, SL_UNKNOWN[facts.kind]);
  add(unknown, rows.filter((r) => !r.ticket).length, "tanpa nomor tiket, dikenali dari waktu, harga dan profit");
  add(
    unknown,
    rows.filter((r) => r.opened_at === r.closed_at).length,
    "waktu buka tidak terbaca, jadi durasi dan deteksi revenge kurang akurat",
  );

  let total: ImportQuality["total"] = null;
  if (facts.reportedNet != null) {
    // Never choose whichever result happens to match: a printed net result must
    // include costs, and a label without a known basis cannot verify those costs.
    const net = round2(rows.reduce((s, r) => s + (r.pnl ?? 0), 0));
    const gross = round2(rows.reduce((s, r) => s + (r.pnl ?? 0) - (r.swap ?? 0) + (r.fees ?? 0), 0));
    const reported = round2(facts.reportedNet);
    const kind = facts.reportedTotalKind ?? "unknown";
    const read = kind === "gross" ? gross : net;
    const diff = round2(reported - read);
    total = { reported, read, diff, kind, matches: kind === "unknown" && net !== gross ? null : Math.abs(diff) < 0.01 };
  }

  return { read: rows.length, selected: rows.length - excluded, skipped, unknown, merged: preview.merged, total };
}
