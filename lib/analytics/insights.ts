// Advice from a trader's own history: finds costly habits (revenge trading,
// layering, overlot, poor risk/reward, ...) and suggests one concrete rule for
// each. Rule-based and explainable. About discipline and risk management only,
// never about what to buy or sell.

import { isOverlot, overlotThreshold, type OverlotRule } from "./lot-unit";
import { formatMoney, formatPercent } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";
import { afterBigDays, findHedges, isStopOut, stopLossCoverage, type ReviewTrade } from "./review";

export type InsightTrade = ReviewTrade;

export type Insight = {
  id: string;
  tone: "danger" | "warn" | "good";
  title: string;
  /** What the history shows, with the numbers. */
  finding: string;
  /** What to do about it. */
  advice: string;
  /** The same advice as one short checklist rule ("" when there is none). */
  rule: string;
  /** Money this habit cost (for ranking). */
  impact: number;
};

export type InsightOptions = {
  currency: AccountCurrency;
  maxTradesPerDay: number | null;
  riskPct: number;
  /** "YYYY-MM-DD" in the trader's time zone. */
  dayOf: (iso: string) => string;
  /** Hour 0–23 in the trader's time zone. */
  hourOf: (iso: string) => number;
};

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const mean = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);
const round2 = (n: number) => Math.round(n * 100) / 100;
const lot = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const winRate = (ts: { pnl: number | null }[]) => (ts.length ? ts.filter((t) => (t.pnl ?? 0) > 0).length / ts.length : 0);

function median(xs: number[]) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function duration(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} menit`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} jam ${minutes % 60} menit`;
  return `${Math.round(hours / 24)} hari`;
}

export { isOverlot, overlotThreshold, type OverlotRule } from "./lot-unit";

export function buildInsights(all: InsightTrade[], opts: InsightOptions): Insight[] {
  const trades = all.filter((t) => t.pnl != null && t.closed_at);
  if (trades.length < 10) return [];
  const money = (v: number) => formatMoney(round2(v), opts.currency);
  const insights: Insight[] = [];
  const grossLoss = -sum(trades.filter((t) => t.pnl! < 0).map((t) => t.pnl!));

  // 1. Revenge trading.
  const revenge = trades.filter((t) => t.emotion === "REVENGE TRADING");
  const revengeNet = sum(revenge.map((t) => t.pnl!));
  if (revenge.length && revengeNet < 0) {
    const gap = Math.round(mean(revenge.map((t) => t.emotionMeta.gapMinutes ?? 0)));
    const mult = mean(revenge.map((t) => t.emotionMeta.lotMultiplier ?? 1));
    insights.push({
      id: "revenge",
      rule: "Setelah rugi, jeda 30 menit dan jangan menaikkan lot",
      tone: "danger",
      title: "Balas dendam setelah rugi",
      finding: `${revenge.length} trade dibuka rata-rata ${gap} menit setelah trade rugi, dengan lot ${mult.toFixed(1)}× lebih besar. Hasilnya ${money(revengeNet)} (win rate ${formatPercent(winRate(revenge), 0)}).`,
      advice:
        "Aturan jeda: setelah trade rugi, tunggu minimal 30 menit sebelum entry lagi dan jangan menaikkan lot. Setelah 2 rugi beruntun, tutup chart untuk hari itu.",
      impact: -revengeNet,
    });
  }

  // 2. FOMO / layering, including adding to a losing position.
  const layering = trades.filter((t) => t.emotion === "FOMO / LAYERING");
  const layeringNet = sum(layering.map((t) => t.pnl!));
  if (layering.length && layeringNet < 0) {
    const averagingDown = layering.filter((t) => {
      const previous = t.emotionMeta.previousEntryPrice;
      if (!t.emotionMeta.stacked || previous == null) return false;
      return t.direction === "long" ? t.entry_price < previous : t.entry_price > previous;
    });
    const { count: maxStack, symbol } = maxOpenAtOnce(trades);
    const parts = [
      `${layering.length} trade menumpuk posisi searah atau entry ulang ≤5 menit, total ${money(layeringNet)}.`,
      averagingDown.length
        ? `${averagingDown.length} di antaranya menambah posisi saat harga sedang melawan (averaging down), hasilnya ${money(sum(averagingDown.map((t) => t.pnl!)))}.`
        : "",
      maxStack >= 3 ? `Paling banyak ${maxStack} posisi ${symbol} terbuka bersamaan.` : "",
    ];
    insights.push({
      id: "layering",
      rule: "Maksimal 2 posisi searah per simbol, tidak menambah posisi yang rugi",
      tone: "danger",
      title: "Menumpuk posisi (FOMO / layering)",
      finding: parts.filter(Boolean).join(" "),
      advice:
        "Batasi maksimal 2 posisi searah per simbol. Jangan menambah posisi yang sedang rugi; tambah hanya jika posisi pertama sudah profit dan stop loss-nya sudah di titik impas.",
      impact: -layeringNet,
    });
  }

  // 3. Overlot, and lots raised step by step while stacking (martingale / grid).
  const rule = overlotThreshold(trades);
  if (rule) {
    const overlot = trades.filter((t) => isOverlot(rule, t));
    const overlotNet = sum(overlot.map((t) => t.pnl!));
    if (overlot.length >= 3 && overlotNet < 0) {
      const overlotLoss = -sum(overlot.filter((t) => t.pnl! < 0).map((t) => t.pnl!));
      insights.push({
        id: "overlot",
      rule: "Pakai lot dari kalkulator risiko untuk setiap entry",
        tone: "danger",
        title: "Lot terlalu besar (overlot)",
        finding: `${overlot.length} trade memakai ${sizeLimits(rule)}, 2× ukuran biasamu. Hasilnya ${money(overlotNet)}, atau ${formatPercent(grossLoss ? overlotLoss / grossLoss : 0, 0)} dari seluruh rugimu.`,
        advice: `Hitung lot dengan kalkulator di menu Checklist & Lot (risiko ${opts.riskPct}% per trade) dan pakai lot itu secara konsisten. Jangan menaikkan lot karena ingin cepat menutup rugi.`,
        impact: -overlotNet,
      });
    }
  }
  const ladders = lotLadders(trades);
  const ladderTrades = ladders.flat();
  const ladderNet = sum(ladderTrades.map((t) => t.pnl!));
  if (ladders.length && ladderNet < 0) {
    const example = ladders.reduce((a, b) => (b.length > a.length ? b : a));
    insights.push({
      id: "martingale",
      rule: "Lot tetap: tidak menaikkan lot saat menambah posisi",
      tone: "danger",
      title: "Lot dinaikkan bertahap (pola martingale / grid)",
      finding: `${ladders.length} kali kamu menambah posisi searah sambil menaikkan lot (misalnya ${lot(example[0].quantity)} → ${lot(example.at(-1)!.quantity)} dalam ${example.length} entry ${example[0].symbol}). Total ${money(ladderNet)}.`,
      advice:
        "Pola ini bisa menghabiskan akun dalam satu pergerakan besar. Pakai lot tetap, batasi jumlah posisi, dan pasang satu stop loss untuk semua posisi searah.",
      impact: -ladderNet,
    });
  }

  // 4. Risk / reward.
  const wins = trades.filter((t) => t.pnl! > 0);
  const losses = trades.filter((t) => t.pnl! < 0);
  if (wins.length >= 5 && losses.length >= 5) {
    const avgWin = mean(wins.map((t) => t.pnl!));
    const avgLoss = -mean(losses.map((t) => t.pnl!));
    const ratio = avgWin / avgLoss;
    if (ratio < 0.8) {
      const needed = avgLoss / (avgWin + avgLoss);
      const net = sum(trades.map((t) => t.pnl!));
      insights.push({
        id: "risk-reward",
      rule: "Target profit minimal sama dengan jarak stop loss",
        tone: net < 0 ? "danger" : "warn",
        title: "Rugi rata-rata lebih besar dari profit",
        finding: `Rata-rata profit ${money(avgWin)}, rata-rata rugi ${money(-avgLoss)} (rasio ${ratio.toFixed(2)} : 1). Dengan rasio ini kamu butuh win rate minimal ${formatPercent(needed, 0)} supaya impas; sekarang ${formatPercent(winRate(trades), 0)}.`,
        advice:
          "Pasang stop loss di setiap trade dan jangan digeser menjauh. Targetkan profit minimal sama dengan jarak stop loss (1:1 atau lebih), dan biarkan posisi profit sampai target.",
        impact: net < 0 ? -net : grossLoss * 0.1,
      });
    }
  }

  // 5. A few large losses.
  if (losses.length >= 20) {
    const worst = [...losses].sort((a, b) => a.pnl! - b.pnl!).slice(0, 5);
    const worstSum = -sum(worst.map((t) => t.pnl!));
    const share = worstSum / grossLoss;
    if (share >= 0.25) {
      const avgWin = wins.length ? mean(wins.map((t) => t.pnl!)) : 0;
      insights.push({
        id: "big-losses",
      rule: "Rugi per trade maksimal 1–2% saldo",
        tone: "warn",
        title: "Beberapa rugi besar menghapus banyak profit",
        finding: `5 rugi terbesar = ${money(-worstSum)} (${formatPercent(share, 0)} dari total rugi).${avgWin > 0 ? ` Rugi terbesar ${money(worst[0].pnl!)} sama dengan ${Math.round(-worst[0].pnl! / avgWin)}× rata-rata profit.` : ""}`,
        advice: "Batasi rugi per trade maksimal 1–2% saldo dengan stop loss yang dipasang sejak entry.",
        impact: worstSum,
      });
    }
  }

  // 6. Holding losers longer than winners.
  const held = (ts: InsightTrade[]) =>
    ts.map((t) => Date.parse(t.closed_at!) - Date.parse(t.opened_at)).filter((ms) => ms > 0);
  const winHold = held(wins);
  const lossHold = held(losses);
  if (winHold.length >= 5 && lossHold.length >= 5) {
    const w = mean(winHold);
    const l = mean(lossHold);
    if (l >= 1.5 * w) {
      const longLosers = losses.filter((t) => Date.parse(t.closed_at!) - Date.parse(t.opened_at) > 2 * w);
      insights.push({
        id: "holding",
      rule: "Keluar saat stop loss kena, tidak menunggu harga kembali",
        tone: "warn",
        title: "Posisi rugi ditahan terlalu lama",
        finding: `Posisi rugi ditahan rata-rata ${duration(l)}, posisi profit hanya ${duration(w)}. ${longLosers.length} posisi rugi yang ditahan lama menyumbang ${money(sum(longLosers.map((t) => t.pnl!)))}.`,
        advice: "Keluar saat stop loss kena, jangan menunggu harga kembali. Beri posisi profit waktu yang sama panjang untuk berkembang.",
        impact: -sum(longLosers.map((t) => t.pnl!)),
      });
    }
  }

  // 7. Overtrading.
  const days = new Map<string, InsightTrade[]>();
  for (const t of trades) {
    const key = opts.dayOf(t.opened_at);
    const day = days.get(key);
    if (day) day.push(t);
    else days.set(key, [t]);
  }
  // Busy = more than the trader's own limit, or more than twice a normal day.
  const normalDay = Math.max(5, Math.round(median([...days.values()].map((d) => d.length))));
  const limit = opts.maxTradesPerDay ?? Math.max(10, normalDay * 2);
  const suggestedLimit = opts.maxTradesPerDay ?? normalDay;
  const busy = [...days.values()].filter((d) => d.length > limit);
  if (busy.length >= 2) {
    const busyNet = sum(busy.flat().map((t) => t.pnl!));
    const otherNet = sum(trades.map((t) => t.pnl!)) - busyNet;
    if (busyNet < 0) {
      insights.push({
        id: "overtrading",
        rule: `Maksimal ${suggestedLimit} trade per hari`,
        tone: "warn",
        title: "Terlalu banyak trade dalam sehari",
        finding: `Di ${busy.length} hari dengan lebih dari ${limit} trade, hasilnya ${money(busyNet)}. Di hari-hari lain ${money(otherNet)}.`,
        advice: `Tetapkan maksimal ${suggestedLimit} trade per hari${opts.maxTradesPerDay ? "" : " (jumlah di hari normalmu)"} di Pengaturan, dan berhenti setelah batas itu atau target harian tercapai.`,
        impact: -busyNet,
      });
    }
  }

  // 8. Hours of the day.
  const minCount = Math.max(5, Math.ceil(trades.length * 0.03));
  const byHour = groupBy(trades, (t) => opts.hourOf(t.opened_at)).filter((g) => g.trades.length >= minCount);
  const worstHour = byHour.sort((a, b) => a.net - b.net)[0];
  const bestHour = byHour.at(-1);
  if (worstHour && worstHour.net < 0) {
    const h = Number(worstHour.key);
    const best = bestHour && bestHour.net > 0 && bestHour !== worstHour ? ` Jam terbaikmu ${pad(Number(bestHour.key))}:00 (${money(bestHour.net)}).` : "";
    insights.push({
      id: "hours",
      rule: `Tidak entry jam ${pad(h)}:00–${pad((h + 1) % 24)}:00 (jam MT5)`,
      tone: "warn",
      title: "Jam trading yang paling merugikan",
      finding: `Entry jam ${pad(h)}:00–${pad((h + 1) % 24)}:00 menghasilkan ${money(worstHour.net)} dari ${worstHour.trades.length} trade.${best} Jam mengikuti waktu di MT5 (jam server broker).`,
      advice: "Kurangi atau hindari entry di jam itu, dan fokus di jam yang terbukti paling baik untukmu.",
      impact: -worstHour.net,
    });
  }

  // 9. Symbols.
  const bySymbol = groupBy(trades, (t) => t.symbol).filter((g) => g.trades.length >= 10).sort((a, b) => a.net - b.net);
  const worstSymbol = bySymbol[0];
  const bestSymbol = bySymbol.at(-1);
  // Skip when the worst symbol is what the trader mostly trades: that is covered by the other advice.
  if (bySymbol.length >= 2 && worstSymbol.net < 0 && worstSymbol.trades.length <= trades.length * 0.7) {
    const best = bestSymbol && bestSymbol.net > 0 ? ` Simbol terbaikmu ${bestSymbol.key} (${money(bestSymbol.net)}).` : "";
    insights.push({
      id: "symbols",
      rule: `Kecilkan lot di ${worstSymbol.key} sampai setupnya jelas`,
      tone: "warn",
      title: `${worstSymbol.key} paling merugikan`,
      finding: `${worstSymbol.key}: ${money(worstSymbol.net)} dari ${worstSymbol.trades.length} trade, win rate ${formatPercent(winRate(worstSymbol.trades), 0)}.${best}`,
      advice: `Kecilkan lot atau berhenti dulu di ${worstSymbol.key} sampai punya setup yang jelas, dan fokus ke simbol yang paling kamu kuasai.`,
      impact: -worstSymbol.net,
    });
  }

  // 10. Margin stop-outs ("[so …]" in MT5).
  const stopOuts = trades.filter(isStopOut);
  if (stopOuts.length) {
    const net = sum(stopOuts.map((t) => t.pnl!));
    const days = new Set(stopOuts.map((t) => opts.dayOf(t.closed_at!))).size;
    insights.push({
      id: "stop-out",
      tone: "danger",
      rule: "Cek total lot terbuka sebelum entry supaya tidak sampai stop-out",
      title: "Posisi ditutup paksa broker (stop-out)",
      finding: `${stopOuts.length} posisi ditutup paksa karena margin tidak cukup, di ${days} hari berbeda. Hasilnya ${money(net)}.`,
      advice:
        "Stop-out terjadi saat total lot terlalu besar dibanding saldo. Batasi total lot yang terbuka bersamaan, dan pasang stop loss di setiap posisi supaya rugi berhenti sebelum broker menutup paksa.",
      impact: Math.max(0, -net),
    });
  }

  // 11. Positions without a stop loss.
  const coverage = stopLossCoverage(trades);
  if (coverage.without >= 10 && coverage.share >= 0.3) {
    insights.push({
      id: "no-sl",
      tone: coverage.withoutNet < 0 && coverage.share >= 0.5 ? "danger" : "warn",
      rule: "Pasang stop loss sebelum menekan buy/sell",
      title: "Banyak posisi tanpa stop loss",
      finding: `${formatPercent(coverage.share, 0)} posisi (${coverage.without}) tidak punya stop loss, hasilnya ${money(coverage.withoutNet)}. Posisi yang ber-SL: ${money(coverage.withNet)}.${coverage.unknown ? ` ${coverage.unknown} posisi lain tidak dihitung karena laporannya tidak menampilkan SL.` : ""}`,
      advice:
        "Tentukan dan pasang SL sebelum entry, lalu jangan digeser menjauh. Laporan MT5 hanya menyimpan SL terakhir, jadi SL yang dihapus sebelum posisi ditutup tercatat kosong.",
      impact: Math.max(0, -coverage.withoutNet) * 0.5,
    });
  }

  // 12. Hedging: opposite positions on the same symbol open at the same time.
  const hedges = findHedges(trades);
  const hedged = trades.filter((t) => hedges.has(t.id));
  const hedgedNet = sum(hedged.map((t) => t.pnl!));
  if (hedged.length >= 10 && hedgedNet < 0) {
    insights.push({
      id: "hedge",
      tone: "warn",
      rule: "Tidak membuka posisi berlawanan untuk mengunci rugi",
      title: "Posisi berlawanan terbuka bersamaan (hedge)",
      finding: `${hedged.length} posisi dibuka atau ditahan saat ada posisi berlawanan di simbol yang sama, total ${money(hedgedNet)}. Profit satu sisi bisa terlihat besar padahal hasil gabungannya rugi.`,
      advice:
        "Hedge mengunci rugi, bukan menghapusnya, dan membuat dua posisi harus dikelola. Lebih baik cut loss sesuai SL, lalu tunggu setup baru.",
      impact: -hedgedNet * 0.5,
    });
  }

  // 13. The day after a big profit day.
  const after = afterBigDays(trades, opts.dayOf);
  if (after && after.nextDayAvg < 0 && after.nextDayAvg < after.allDaysAvg) {
    insights.push({
      id: "after-big-day",
      tone: "warn",
      rule: "Setelah hari profit besar, pakai lot dan batas yang sama",
      title: "Hari setelah profit besar sering rugi",
      finding: `Setelah ${after.bigDays} hari dengan profit besar (≥ ${money(after.threshold)}), hari trading berikutnya rata-rata ${money(after.nextDayAvg)}. Rata-rata semua hari ${money(after.allDaysAvg)}.`,
      advice: "Mulai hari setelah profit besar dengan lot, batas rugi dan jumlah trade yang sama. Profit kemarin bukan alasan untuk lebih agresif.",
      impact: -after.nextDayAvg * after.bigDays,
    });
  }

  if (!insights.length) {
    insights.push({
      id: "good",
      rule: "",
      tone: "good",
      title: "Tidak ada kebiasaan merugikan yang menonjol",
      finding: `Dari ${trades.length} trade, tidak terlihat pola revenge, layering, overlot atau rasio risiko yang buruk.`,
      advice: "Pertahankan aturanmu dan terus isi checklist sebelum entry.",
      impact: 0,
    });
  }

  return insights.sort((a, b) => b.impact - a.impact);
}

const pad = (n: number) => String(n).padStart(2, "0");

function groupBy<K extends string | number>(trades: InsightTrade[], keyOf: (t: InsightTrade) => K) {
  const groups = new Map<K, InsightTrade[]>();
  for (const t of trades) {
    const key = keyOf(t);
    const group = groups.get(key);
    if (group) group.push(t);
    else groups.set(key, [t]);
  }
  return [...groups.entries()].map(([key, ts]) => ({ key: String(key), trades: ts, net: sum(ts.map((t) => t.pnl!)) }));
}

/** Most positions open at the same time on one symbol and direction. */
function maxOpenAtOnce(trades: InsightTrade[]) {
  let best = { count: 0, symbol: "" };
  for (const group of groupBy(trades, (t) => `${t.symbol}\u0000${t.direction}`)) {
    const events = group.trades.flatMap((t) => [
      { at: Date.parse(t.opened_at), step: 1 },
      { at: Date.parse(t.closed_at!), step: -1 },
    ]);
    // Closes before opens at the same instant.
    events.sort((a, b) => a.at - b.at || a.step - b.step);
    let open = 0;
    for (const e of events) {
      open += e.step;
      if (open > best.count) best = { count: open, symbol: group.trades[0].symbol };
    }
  }
  return best;
}

/** Runs of 3+ stacked same-side entries where each lot is larger than the one before. */
function lotLadders(trades: InsightTrade[]) {
  const ladders: InsightTrade[][] = [];
  for (const group of groupBy(trades, (t) => `${t.symbol}\u0000${t.direction}`)) {
    const sorted = [...group.trades].sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at));
    let run: InsightTrade[] = [];
    for (const t of sorted) {
      const last = run.at(-1);
      if (last && t.emotion === "FOMO / LAYERING" && t.quantity > last.quantity) run.push(t);
      else {
        if (run.length >= 3) ladders.push(run);
        run = [t];
      }
    }
    if (run.length >= 3) ladders.push(run);
  }
  return ladders;
}

/** "lot 0.2 atau lebih" / "100 lembar atau lebih", per unit in the rule. */
function sizeLimits(rule: NonNullable<OverlotRule>): string {
  const parts = [];
  if (rule.lots != null) parts.push(`lot ${lot(rule.lots)} atau lebih`);
  if (rule.shares != null) parts.push(`${lot(rule.shares)} lembar saham atau lebih`);
  return parts.join(" / ");
}
