// "Cek rencana trade": judges a planned entry against the trader's own rules
// from three angles, like the risk team in TradingAgents (conservative,
// neutral, aggressive). Only risk and discipline; never market direction.

import { calculateLot, type InstrumentPreset } from "./lot-size";

/** "unknown": a required number could not be worked out, so the plan cannot be approved. */
export type Verdict = "ok" | "warn" | "unknown" | "stop";

export type PlanInput = {
  instrument: InstrumentPreset;
  direction: "long" | "short";
  entry: number;
  stopLoss: number | null;
  lot: number;
  balance: number | null;
  riskPct: number;
  /** Account units per 1 USD (IDR accounts), else 1. */
  accountPerUsd?: number;
  usdToQuote?: number;
  maxDailyLoss: number | null;
  maxTradesPerDay: number | null;
  todayPnl: number | null;
  todayTrades: number | null;
  /** False until a real broker clock or manual recent-loss details are available. */
  recentLossKnown?: boolean;
  /** The most recent closed trade, if any. */
  lastClosed: { pnl: number; closedAtMs: number; quantity: number } | null;
  /** Last entry today on the same symbol and direction, if any. */
  lastSameSideEntryMs: number | null;
  overlotThreshold: number | null;
  nowMs: number;
};

export type Perspective = { name: string; verdict: Verdict; points: string[] };

const ORDER: Verdict[] = ["ok", "warn", "unknown", "stop"];
const worst = (verdicts: Verdict[]): Verdict => verdicts.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), "ok");

export function checkPlan(p: PlanInput, money: (v: number) => string): { verdict: Verdict; perspectives: Perspective[]; risk: number | null } {
  // Money lost if the stop loss is hit with this lot.
  let risk: number | null = null;
  let maxLot: number | null = null;
  let riskError: string | null = null;
  if (p.stopLoss && p.balance) {
    const r = calculateLot({
      instrument: p.instrument,
      balance: p.balance,
      riskPct: p.riskPct,
      entry: p.entry,
      stopLoss: p.stopLoss,
      usdToQuote: p.usdToQuote,
      accountPerUsd: p.accountPerUsd,
    });
    if (r.ok) {
      risk = Math.round(p.lot * r.lossPerLot * 100) / 100;
      maxLot = r.lot;
    } else riskError = r.error;
  }

  // 1. Conservative: risk per trade.
  const conservative: Perspective = { name: "Risiko per trade", verdict: "ok", points: [] };
  const wrongSide =
    p.stopLoss != null && (p.direction === "long" ? p.stopLoss >= p.entry : p.stopLoss <= p.entry);
  if (!p.stopLoss) {
    conservative.verdict = "stop";
    conservative.points.push("Tidak ada stop loss: rugi tidak terbatas. Tentukan SL dulu.");
  } else if (wrongSide) {
    conservative.verdict = "stop";
    conservative.points.push(p.direction === "long" ? "Untuk buy, SL harus di bawah harga entry." : "Untuk sell, SL harus di atas harga entry.");
  } else if (!p.balance) {
    conservative.verdict = "unknown";
    conservative.points.push("Belum bisa dinilai: isi saldo awal akun di Pengaturan supaya risiko per trade bisa dihitung.");
  } else if (risk == null) {
    // Never approve a plan whose risk could not be worked out.
    conservative.verdict = "unknown";
    conservative.points.push(`Belum bisa dinilai: ${riskError ?? "risiko tidak bisa dihitung"}`);
  } else {
    const planned = (p.balance * p.riskPct) / 100;
    const pct = (risk / p.balance) * 100;
    conservative.points.push(`Kalau kena SL: rugi ${money(risk)} (${pct.toFixed(2)}% saldo). Aturanmu ${p.riskPct}%.`);
    if (risk > planned * 2) conservative.verdict = "stop";
    else if (risk > planned * 1.1) conservative.verdict = "warn";
    if (conservative.verdict !== "ok" && maxLot != null) conservative.points.push(`Lot sesuai aturan: ${maxLot}.`);
  }

  // 2. Neutral: daily limits.
  const neutral: Perspective = { name: "Batas harian", verdict: "ok", points: [] };
  const countKnown = p.todayTrades != null && Number.isInteger(p.todayTrades) && p.todayTrades >= 0;
  const pnlKnown = p.todayPnl != null && Number.isFinite(p.todayPnl);
  if (!countKnown || !pnlKnown) {
    neutral.verdict = "unknown";
    neutral.points.push("Belum bisa dinilai: lengkapi P&L dan jumlah entry hari ini, atau atur jam server broker di Pengaturan.");
  }
  if (p.maxTradesPerDay != null && countKnown) {
    neutral.points.push(`Trade hari ini: ${p.todayTrades} dari maksimal ${p.maxTradesPerDay}.`);
    if (p.todayTrades! >= p.maxTradesPerDay) neutral.verdict = "stop";
  }
  if (p.maxDailyLoss != null && pnlKnown) {
    const left = Math.round((p.maxDailyLoss + Math.min(0, p.todayPnl!)) * 100) / 100;
    neutral.points.push(`Sisa batas rugi hari ini: ${money(Math.max(0, left))}.`);
    if (left <= 0) neutral.verdict = "stop";
    else if (risk != null && risk > left) {
      neutral.verdict = worst([neutral.verdict, "warn"]);
      neutral.points.push("Kalau trade ini kena SL, batas rugi harian terlewati.");
    }
  }
  if (!neutral.points.length) neutral.points.push("Belum ada batas harian. Atur di Pengaturan.");

  // 3. Aggressive devil's advocate: emotion and exposure patterns.
  const emotion: Perspective = { name: "Penjaga emosi", verdict: "ok", points: [] };
  if (p.recentLossKnown === false) {
    emotion.verdict = "unknown";
    emotion.points.push("Waktu dan hasil trade terakhir belum dikonfirmasi. Lengkapi kondisimu sekarang sebelum menilai pola setelah rugi.");
  }
  const sinceLoss = p.lastClosed && p.lastClosed.pnl < 0 ? (p.nowMs - p.lastClosed.closedAtMs) / 60_000 : null;
  if (sinceLoss != null && sinceLoss >= 0 && sinceLoss < 30) {
    const bigger = p.lot >= p.lastClosed!.quantity * 1.5;
    emotion.verdict = worst([emotion.verdict, bigger ? "stop" : "warn"]);
    emotion.points.push(
      `Baru ${Math.round(sinceLoss)} menit sejak trade rugi${bigger ? `, dan lot naik ${p.lastClosed!.quantity} → ${p.lot}` : ""}. Ini pola revenge trading.`,
    );
  }
  if (p.lastSameSideEntryMs != null && p.nowMs - p.lastSameSideEntryMs <= 5 * 60_000) {
    emotion.verdict = worst([emotion.verdict, "warn"]);
    emotion.points.push("Ada entry searah di simbol ini kurang dari 5 menit lalu. Ini menumpuk posisi (FOMO).");
  }
  if (p.overlotThreshold != null && p.lot >= p.overlotThreshold - 1e-9) {
    emotion.verdict = worst([emotion.verdict, "warn"]);
    emotion.points.push(`Lot ${p.lot} minimal 2× lot biasamu. Pastikan ini direncanakan, bukan untuk menutup rugi.`);
  }
  if (!emotion.points.length) emotion.points.push("Tidak ada tanda revenge, FOMO atau overlot dari trade terakhirmu.");

  const perspectives = [conservative, neutral, emotion];
  return { verdict: worst(perspectives.map((x) => x.verdict)), perspectives, risk };
}
