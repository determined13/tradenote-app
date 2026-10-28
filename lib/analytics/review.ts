// Account review: best and worst trades with lessons, hedges, stop-outs,
// stop loss coverage, months, weekly rule-keeping and the last day's lesson.
// Pure functions over labelled trades. Reviews the past; never says what to trade next.

import type { LabeledTrade, PsychTrade } from "./psychology";

export type ReviewTrade = LabeledTrade<
  PsychTrade & {
    entry_price: number;
    exit_price?: number | null;
    stop_loss?: number | null;
    tags?: string[];
  }
>;

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const round2 = (n: number) => Math.round(n * 100) / 100;
const time = (iso: string) => Date.parse(iso);
const closed = <T extends ReviewTrade>(ts: T[]) => ts.filter((t) => t.pnl != null && t.closed_at);

export const isStopOut = (t: ReviewTrade) => t.tags?.includes("stop-out") ?? false;
export const hasStopLoss = (t: ReviewTrade) => (t.stop_loss != null && t.stop_loss > 0) || (t.tags?.includes("sl") ?? false);
/** A null legacy field is unknown. Only an observed price, SL close reason,
 * or explicit zero/absence recorded by the importer establishes SL use. */
export const stopLossKnown = (t: ReviewTrade) => hasStopLoss(t) || (t.tags?.includes("sl-none") ?? false);
/** Known to have had no stop loss. Unknown is never counted as a rule break. */
export const missingStopLoss = (t: ReviewTrade) => stopLossKnown(t) && !hasStopLoss(t);

/**
 * Opposite positions on the same symbol that were open at the same time.
 * Returns, per trade id, the ids of the opposite trades that overlapped it.
 */
export function findHedges(trades: ReviewTrade[]): Map<string, string[]> {
  const partners = new Map<string, string[]>();
  const bySymbol = new Map<string, ReviewTrade[]>();
  for (const t of closed(trades)) {
    const list = bySymbol.get(t.symbol);
    if (list) list.push(t);
    else bySymbol.set(t.symbol, [t]);
  }
  for (const list of bySymbol.values()) {
    const sorted = [...list].sort((a, b) => time(a.opened_at) - time(b.opened_at));
    const active: ReviewTrade[] = [];
    for (const t of sorted) {
      const openedAt = time(t.opened_at);
      // Drop positions that closed before this one opened.
      for (let i = active.length - 1; i >= 0; i--) if (time(active[i].closed_at!) <= openedAt) active.splice(i, 1);
      for (const other of active) {
        if (other.direction === t.direction) continue;
        partners.set(t.id, [...(partners.get(t.id) ?? []), other.id]);
        partners.set(other.id, [...(partners.get(other.id) ?? []), t.id]);
      }
      active.push(t);
    }
  }
  return partners;
}

export type NotableTrade = {
  trade: ReviewTrade;
  /** Short facts: "Hedge", "Stop-out", "Tanpa SL", "Overlot", emotion. */
  notes: string[];
  /** Combined result with the opposite trade opened within 5 minutes, when there is one. */
  pairPnl: number | null;
  lesson: string;
};

function describe(
  t: ReviewTrade,
  kind: "best" | "worst",
  hedges: Map<string, string[]>,
  byId: Map<string, ReviewTrade>,
  overlot: number | null,
): NotableTrade {
  const notes: string[] = [];
  // The deliberate hedge: an opposite trade opened within 5 minutes.
  const pair = (hedges.get(t.id) ?? [])
    .map((id) => byId.get(id)!)
    .filter((o) => Math.abs(time(o.opened_at) - time(t.opened_at)) <= 5 * 60_000);
  const pairPnl = pair.length ? round2(t.pnl! + sum(pair.map((o) => o.pnl!))) : null;
  if (pair.length) notes.push("Hedge");
  else if (hedges.has(t.id)) notes.push("Ada posisi berlawanan");
  if (isStopOut(t)) notes.push("Stop-out");
  if (missingStopLoss(t)) notes.push("Tanpa SL");
  else if (!stopLossKnown(t)) notes.push("SL tidak tercatat");
  if (overlot != null && t.quantity >= overlot - 1e-9) notes.push("Overlot");
  if (t.emotion !== "TENANG") notes.push(t.emotion);

  let lesson: string;
  if (kind === "best") {
    const risky = isStopOut(t) || hedges.has(t.id) || (overlot != null && t.quantity >= overlot - 1e-9) || t.emotion !== "TENANG";
    if (pair.length) lesson = `Profit ini dibarengi posisi berlawanan; hasil gabungannya ${pairPnl! >= 0 ? "+" : ""}${pairPnl}. Nilai hasil satu ide secara utuh, bukan per tiket.`;
    else if (missingStopLoss(t)) lesson = "Profit tanpa stop loss belum membuktikan rencana risiko yang baik. Catat setupnya, lalu ulangi dengan SL terpasang.";
    else if (risky) lesson = `Profit ini datang dari kondisi berisiko (${notes.join(", ")}). Hasil bagus, tapi bukan pola untuk diulang.`;
    else if (!stopLossKnown(t)) lesson = "Trade ini profit, tetapi data stop loss tidak tersedia. Lengkapi rencana risiko sebelum menilai apakah setup ini layak diulang.";
    else lesson = "Contoh yang layak diulang: catat setup, alasan entry dan cara keluarnya di jurnal.";
  } else if (isStopOut(t)) lesson = "Ditutup paksa broker karena margin tidak cukup. Batasi total lot terbuka supaya tidak sampai stop-out.";
  else if (pair.length) lesson = `Hedge tidak menghapus rugi; hasil gabungannya ${pairPnl! >= 0 ? "+" : ""}${pairPnl}. Lebih baik cut loss daripada membuka posisi lawan.`;
  else if (missingStopLoss(t)) lesson = "Tanpa stop loss, rugi dibiarkan membesar. Pasang SL sejak entry dan jangan digeser menjauh.";
  else if (overlot != null && t.quantity >= overlot - 1e-9) lesson = "Lot jauh di atas biasanya membuat rugi ini membesar. Pakai lot dari kalkulator risiko.";
  else if (t.emotion === "REVENGE TRADING") lesson = "Dibuka sesaat setelah rugi dengan lot lebih besar. Ambil jeda setelah loss.";
  else if (t.emotion === "FOMO / LAYERING") lesson = "Bagian dari posisi yang ditumpuk searah. Batasi jumlah posisi per simbol.";
  else if (!stopLossKnown(t)) lesson = "Data stop loss tidak tersedia, jadi kepatuhan terhadap SL belum bisa dinilai. Cocokkan trade ini dengan rencana risikomu.";
  else lesson = "Stop loss tercatat pada trade ini. Cocokkan harga keluar dan besarnya rugi dengan rencana risikomu.";

  return { trade: t, notes, pairPnl, lesson };
}

export function notableTrades(trades: ReviewTrade[], overlot: number | null, count = 3) {
  const list = closed(trades);
  const hedges = findHedges(list);
  const byId = new Map(list.map((t) => [t.id, t]));
  const sorted = [...list].sort((a, b) => b.pnl! - a.pnl!);
  return {
    best: sorted.filter((t) => t.pnl! > 0).slice(0, count).map((t) => describe(t, "best", hedges, byId, overlot)),
    worst: sorted.filter((t) => t.pnl! < 0).reverse().slice(0, count).map((t) => describe(t, "worst", hedges, byId, overlot)),
  };
}

export type MonthRow = { month: string; trades: number; net: number; winRate: number; profitFactor: number | null; stopOuts: number };

/** One row per month ("YYYY-MM"), newest first. */
export function monthlyBreakdown(trades: ReviewTrade[], dayOf: (iso: string) => string): MonthRow[] {
  const months = new Map<string, ReviewTrade[]>();
  for (const t of closed(trades)) {
    const key = dayOf(t.closed_at!).slice(0, 7);
    const list = months.get(key);
    if (list) list.push(t);
    else months.set(key, [t]);
  }
  return [...months.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, ts]) => {
      const profit = sum(ts.filter((t) => t.pnl! > 0).map((t) => t.pnl!));
      const loss = -sum(ts.filter((t) => t.pnl! < 0).map((t) => t.pnl!));
      return {
        month,
        trades: ts.length,
        net: round2(profit - loss),
        winRate: ts.filter((t) => t.pnl! > 0).length / ts.length,
        profitFactor: loss ? profit / loss : null,
        stopOuts: ts.filter(isStopOut).length,
      };
    });
}

/** A trade that broke a rule: revenge, stacked layering, overlot or a stop-out. */
export function breaksRule(t: ReviewTrade, overlot: number | null) {
  return (
    t.emotion === "REVENGE TRADING" ||
    (t.emotion === "FOMO / LAYERING" && t.emotionMeta.stacked === true) ||
    (overlot != null && t.quantity >= overlot - 1e-9) ||
    isStopOut(t)
  );
}

export type WeekRow = { week: string; trades: number; net: number; breaks: number };

/** Monday of the week of a "YYYY-MM-DD" day. */
function weekStart(day: string) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/**
 * Rule-keeping per week, and how disciplined weeks compare with the others
 * (weeks at or below the median share of rule-breaking trades).
 */
export function weeklyAdherence(trades: ReviewTrade[], overlot: number | null, dayOf: (iso: string) => string) {
  const weeks = new Map<string, WeekRow>();
  for (const t of closed(trades)) {
    const key = weekStart(dayOf(t.opened_at));
    const row = weeks.get(key) ?? { week: key, trades: 0, net: 0, breaks: 0 };
    row.trades++;
    row.net = round2(row.net + t.pnl!);
    if (breaksRule(t, overlot)) row.breaks++;
    weeks.set(key, row);
  }
  const rows = [...weeks.values()].sort((a, b) => b.week.localeCompare(a.week));
  const rates = rows.map((r) => r.breaks / r.trades).sort((a, b) => a - b);
  const medianRate = rates.length ? rates[Math.floor((rates.length - 1) / 2)] : 0;
  const disciplined = rows.filter((r) => r.breaks / r.trades <= medianRate);
  const others = rows.filter((r) => r.breaks / r.trades > medianRate);
  const avg = (rs: WeekRow[]) => (rs.length ? round2(sum(rs.map((r) => r.net)) / rs.length) : null);
  return { rows, disciplinedAvg: avg(disciplined), othersAvg: avg(others), disciplinedWeeks: disciplined.length, otherWeeks: others.length };
}

/** Average result on the trading day right after a big profit day (top fifth of green days). */
export function afterBigDays(trades: ReviewTrade[], dayOf: (iso: string) => string) {
  const days = new Map<string, number>();
  for (const t of closed(trades)) {
    const key = dayOf(t.closed_at!);
    days.set(key, (days.get(key) ?? 0) + t.pnl!);
  }
  const ordered = [...days.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const green = ordered.map(([, v]) => v).filter((v) => v > 0).sort((a, b) => b - a);
  if (green.length < 5 || ordered.length < 10) return null;
  const threshold = green[Math.max(0, Math.ceil(green.length / 5) - 1)];
  const next: number[] = [];
  for (let i = 0; i < ordered.length - 1; i++) if (ordered[i][1] >= threshold) next.push(ordered[i + 1][1]);
  if (next.length < 3) return null;
  return {
    bigDays: next.length,
    threshold: round2(threshold),
    nextDayAvg: round2(sum(next) / next.length),
    allDaysAvg: round2(sum(ordered.map(([, v]) => v)) / ordered.length),
  };
}

/** Stop loss use among trades whose source shows stop losses; `unknown` counts the rest. */
export function stopLossCoverage(trades: ReviewTrade[]) {
  const all = closed(trades);
  const list = all.filter(stopLossKnown);
  const without = list.filter((t) => !hasStopLoss(t));
  return {
    share: list.length ? without.length / list.length : 0,
    without: without.length,
    withoutNet: round2(sum(without.map((t) => t.pnl!))),
    withNet: round2(sum(list.filter(hasStopLoss).map((t) => t.pnl!))),
    unknown: all.length - list.length,
  };
}

export type DayLesson = {
  day: string;
  trades: number;
  net: number;
  breaks: { label: string; count: number; pnl: number }[];
  lesson: string;
};

/** What the last trading day shows, and one lesson to carry into the next session. */
export function lastDayLesson(trades: ReviewTrade[], overlot: number | null, dayOf: (iso: string) => string): DayLesson | null {
  const list = closed(trades);
  if (!list.length) return null;
  const day = list.map((t) => dayOf(t.closed_at!)).sort().at(-1)!;
  const today = list.filter((t) => dayOf(t.closed_at!) === day);
  const group = (label: string, test: (t: ReviewTrade) => boolean) => {
    const ts = today.filter(test);
    return { label, count: ts.length, pnl: round2(sum(ts.map((t) => t.pnl!))) };
  };
  const breaks = [
    group("Revenge trading", (t) => t.emotion === "REVENGE TRADING"),
    group("Menumpuk posisi", (t) => t.emotion === "FOMO / LAYERING" && t.emotionMeta.stacked === true),
    group("Overlot", (t) => overlot != null && t.quantity >= overlot - 1e-9),
    group("Stop-out", isStopOut),
    group("Tanpa SL", missingStopLoss),
  ].filter((b) => b.count > 0);

  const RULE: Record<string, string> = {
    "Revenge trading": "Hari ini: setelah trade rugi, jeda 30 menit dan jangan menaikkan lot.",
    "Menumpuk posisi": "Hari ini: maksimal 2 posisi searah per simbol, dan jangan menambah posisi yang sedang rugi.",
    Overlot: "Hari ini: pakai lot dari kalkulator risiko untuk setiap entry.",
    "Stop-out": "Hari ini: hitung total lot terbuka sebelum entry supaya margin tidak habis.",
    "Tanpa SL": "Hari ini: pasang stop loss sebelum menekan tombol buy/sell.",
  };
  const costliest = [...breaks].filter((b) => b.pnl < 0).sort((a, b) => a.pnl - b.pnl)[0];
  // A rule broken on a profitable day is still a rule broken: profit is not proof of discipline.
  const mostFrequent = [...breaks].sort((a, b) => b.count - a.count)[0];
  const unknownSl = today.filter((t) => !stopLossKnown(t)).length;
  const net = round2(sum(today.map((t) => t.pnl!)));
  const lesson = costliest
    ? RULE[costliest.label]
    : mostFrequent
      ? `Hasilnya tidak rugi, tapi ada ${mostFrequent.count} trade "${mostFrequent.label}". Profit tidak membuktikan disiplin. ${RULE[mostFrequent.label]}`
      : unknownSl > 0
        ? `${unknownSl} trade tidak memiliki data stop loss. Disiplin risiko belum bisa dinilai sepenuhnya; lengkapi catatan SL dan periksa rencanamu.`
        : net >= 0
        ? "Hari yang disiplin. Ulangi persiapan dan aturan yang sama, termasuk batas harian."
        : "Rugi tanpa pelanggaran aturan adalah bagian dari trading. Tetap pada batas harian dan jangan menambah lot untuk mengejar.";
  return { day, trades: today.length, net, breaks, lesson };
}
