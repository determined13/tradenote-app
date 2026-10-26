import { Brain } from "lucide-react";
import { EMOTION_RULES, mostExpensiveEmotion, type EmotionSummary } from "@/lib/analytics/psychology";
import { formatMoney, formatPercent } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";
import { EmotionBadge } from "./emotion-badge";

export function EmotionInsight({ summary, currency }: { summary: EmotionSummary[]; currency: AccountCurrency }) {
  const worst = mostExpensiveEmotion(summary);
  const calm = summary.find((s) => s.emotion === "TENANG");

  return (
    <section className="card flex flex-col gap-4 p-5">
      <header className="flex items-center gap-2">
        <Brain className="size-4 text-accent" />
        <h2 className="font-semibold">Emosi paling mahal</h2>
      </header>

      {worst ? (
        <div>
          <EmotionBadge emotion={worst.emotion} />
          <p className="num mt-3 text-3xl font-semibold text-loss">{formatMoney(worst.netPnl, currency)}</p>
          <p className="mt-1 text-sm text-muted">
            dari {worst.count} trade, win rate {formatPercent(worst.winRate, 0)}.
            {calm && calm.count > 0 && (
              <>
                {" "}
                Saat tenang: {formatMoney(calm.netPnl, currency, { sign: true })} dari {calm.count} trade, win rate{" "}
                {formatPercent(calm.winRate, 0)}.
              </>
            )}
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted">
          Belum ada pola emosi yang merugikan. Bagus, pertahankan disiplinnya.
        </p>
      )}

      <ul className="flex flex-col gap-2 border-t border-border pt-4 text-sm">
        {summary.map((s) => (
          <li key={s.emotion} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="flex items-center gap-2 whitespace-nowrap">
              <EmotionBadge emotion={s.emotion} />
              <span className="text-muted">{s.count} trade</span>
            </span>
            <span className={`num ml-auto whitespace-nowrap ${s.netPnl > 0 ? "text-profit" : s.netPnl < 0 ? "text-loss" : "text-muted"}`}>
              {formatMoney(s.netPnl, currency, { sign: true })}
            </span>
          </li>
        ))}
      </ul>

      <p className="text-xs text-muted">
        Label ini indikasi pola perilaku dari waktu dan lot, bukan penilaian kondisi emosimu: revenge = masuk ≤{EMOTION_RULES.revengeWindowMinutes} menit setelah rugi
        dengan lot ≥{EMOTION_RULES.revengeLotMultiplier}×; layering = menumpuk posisi searah atau entry ulang ≤
        {EMOTION_RULES.layeringWindowMinutes} menit.
      </p>
    </section>
  );
}
