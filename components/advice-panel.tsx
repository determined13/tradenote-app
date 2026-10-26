import { CircleCheck, Lightbulb, OctagonAlert, TriangleAlert } from "lucide-react";
import type { Insight } from "@/lib/analytics/insights";

const TONE = {
  danger: { icon: OctagonAlert, color: "text-loss", border: "border-loss/30" },
  warn: { icon: TriangleAlert, color: "text-warn", border: "border-warn/30" },
  good: { icon: CircleCheck, color: "text-profit", border: "border-profit/30" },
} as const;

/** Coaching from the trader's own history, most costly habit first. */
export function AdvicePanel({ insights }: { insights: Insight[] }) {
  if (!insights.length) return null;
  const [top, rest] = [insights.slice(0, 4), insights.slice(4)];

  return (
    <section className="card flex flex-col gap-4 p-5">
      <header className="flex items-center gap-2">
        <Lightbulb className="size-4 text-accent" />
        <h2 className="font-semibold">Saran perbaikan</h2>
        <span className="text-xs text-muted">· diurutkan dari kebiasaan yang paling mahal</span>
      </header>

      <ul className="grid gap-3 lg:grid-cols-2">
        {top.map((insight) => (
          <AdviceItem key={insight.id} insight={insight} />
        ))}
      </ul>

      {rest.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer list-none text-sm text-accent hover:underline">
            <span className="group-open:hidden">Tampilkan {rest.length} saran lainnya</span>
            <span className="hidden group-open:inline">Sembunyikan saran lainnya</span>
          </summary>
          <ul className="mt-3 grid gap-3 lg:grid-cols-2">
            {rest.map((insight) => (
              <AdviceItem key={insight.id} insight={insight} />
            ))}
          </ul>
        </details>
      )}

      <p className="text-xs text-muted">
        Dihitung otomatis dari riwayat trade akun ini untuk membantu disiplin dan manajemen risiko. Label emosi adalah
        indikasi pola perilaku, bukan diagnosis. Bukan rekomendasi beli/jual atau nasihat investasi.
      </p>
    </section>
  );
}

function AdviceItem({ insight }: { insight: Insight }) {
  const tone = TONE[insight.tone];
  const Icon = tone.icon;
  return (
    <li className={`flex flex-col gap-2 rounded-xl border bg-background/40 p-4 ${tone.border}`}>
      <h3 className={`flex items-start gap-2 font-semibold ${tone.color}`}>
        <Icon className="mt-0.5 size-4 shrink-0" />
        {insight.title}
      </h3>
      <p className="text-sm text-muted">{insight.finding}</p>
      <p className="text-sm">
        <span className="font-semibold text-foreground">Saran: </span>
        {insight.advice}
      </p>
    </li>
  );
}
