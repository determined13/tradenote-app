import { CalendarRange, ShieldCheck, Trophy } from "lucide-react";
import type { MonthRow, NotableTrade, WeekRow } from "@/lib/analytics/review";
import { formatDateTime, formatMoney, formatNumber, formatPercent, pnlColor } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";

const monthName = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" });
const weekName = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });

/** Account review: notable trades with lessons, months and weekly rule-keeping. */
export function ReviewSection({
  notable,
  months,
  weekly,
  currency,
}: {
  notable: { best: NotableTrade[]; worst: NotableTrade[] };
  months: MonthRow[];
  weekly: { rows: WeekRow[]; disciplinedAvg: number | null; othersAvg: number | null; disciplinedWeeks: number; otherWeeks: number };
  currency: AccountCurrency;
}) {
  return (
    <div className="flex flex-col gap-6">
      <section className="card flex flex-col gap-4 p-5">
        <header className="flex items-center gap-2">
          <Trophy className="size-4 text-accent" />
          <h2 className="font-semibold">Trade terbaik &amp; terburuk</h2>
          <span className="text-xs text-muted">· dengan pelajarannya</span>
        </header>
        <div className="grid gap-4 lg:grid-cols-2">
          <NotableList title="Profit terbesar" items={notable.best} currency={currency} />
          <NotableList title="Rugi terbesar" items={notable.worst} currency={currency} />
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card flex flex-col gap-3 p-5">
          <header className="flex items-center gap-2">
            <CalendarRange className="size-4 text-accent" />
            <h2 className="font-semibold">Per bulan</h2>
          </header>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  <th className="py-2 font-medium">Bulan</th>
                  <th className="py-2 text-right font-medium">Trade</th>
                  <th className="py-2 text-right font-medium">Win rate</th>
                  <th className="py-2 text-right font-medium">PF</th>
                  <th className="py-2 text-right font-medium">Stop-out</th>
                  <th className="py-2 text-right font-medium">Net</th>
                </tr>
              </thead>
              <tbody>
                {months.map((m) => (
                  <tr key={m.month} className="border-b border-border/60 last:border-0">
                    <td className="py-2 capitalize">{monthName.format(new Date(`${m.month}-01T00:00:00Z`))}</td>
                    <td className="num py-2 text-right">{m.trades}</td>
                    <td className="num py-2 text-right">{formatPercent(m.winRate, 0)}</td>
                    <td className="num py-2 text-right">{m.profitFactor == null ? "∞" : formatNumber(m.profitFactor)}</td>
                    <td className={`num py-2 text-right ${m.stopOuts ? "text-loss" : "text-muted"}`}>{m.stopOuts}</td>
                    <td className={`num py-2 text-right font-medium ${pnlColor(m.net)}`}>{formatMoney(m.net, currency, { sign: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card flex flex-col gap-3 p-5">
          <header className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-accent" />
            <h2 className="font-semibold">Kepatuhan aturan per minggu</h2>
          </header>
          {weekly.disciplinedAvg != null && weekly.othersAvg != null && weekly.otherWeeks > 0 && (
            <p className="text-sm text-muted">
              Minggu dengan sedikit pelanggaran ({weekly.disciplinedWeeks} minggu): rata-rata{" "}
              <span className={`num ${pnlColor(weekly.disciplinedAvg)}`}>{formatMoney(weekly.disciplinedAvg, currency, { sign: true })}</span> per minggu.
              Minggu lain ({weekly.otherWeeks} minggu):{" "}
              <span className={`num ${pnlColor(weekly.othersAvg)}`}>{formatMoney(weekly.othersAvg, currency, { sign: true })}</span>.
            </p>
          )}
          <p className="text-xs text-muted">Pelanggaran = revenge, menumpuk posisi, overlot atau stop-out.</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[360px] text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  <th className="py-2 font-medium">Minggu</th>
                  <th className="py-2 text-right font-medium">Trade</th>
                  <th className="py-2 text-right font-medium">Pelanggaran</th>
                  <th className="py-2 text-right font-medium">Net</th>
                </tr>
              </thead>
              <tbody>
                {weekly.rows.slice(0, 8).map((w) => (
                  <tr key={w.week} className="border-b border-border/60 last:border-0">
                    <td className="py-2">{weekName.format(new Date(`${w.week}T00:00:00Z`))}</td>
                    <td className="num py-2 text-right">{w.trades}</td>
                    <td className={`num py-2 text-right ${w.breaks / w.trades > 0.5 ? "text-loss" : w.breaks ? "text-warn" : "text-profit"}`}>
                      {formatPercent(w.breaks / w.trades, 0)}
                    </td>
                    <td className={`num py-2 text-right font-medium ${pnlColor(w.net)}`}>{formatMoney(w.net, currency, { sign: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}

function NotableList({ title, items, currency }: { title: string; items: NotableTrade[]; currency: AccountCurrency }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-muted">{title}</h3>
      {items.length === 0 && <p className="text-sm text-muted">Belum ada.</p>}
      <ul className="flex flex-col gap-2">
        {items.map(({ trade, notes, pairPnl, lesson }) => (
          <li key={trade.id} className="rounded-xl border border-border bg-background/40 p-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span>
                <span className="font-medium">{trade.symbol}</span>{" "}
                <span className={trade.direction === "long" ? "text-profit" : "text-loss"}>{trade.direction === "long" ? "Buy" : "Sell"}</span>{" "}
                <span className="num text-muted">{formatNumber(trade.quantity)} lot</span>
                <span className="text-muted"> · {formatDateTime(trade.closed_at)}</span>
              </span>
              <span className={`num font-semibold ${pnlColor(trade.pnl)}`}>{formatMoney(trade.pnl, currency, { sign: true })}</span>
            </div>
            {notes.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {notes.map((n) => (
                  <span key={n} className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted">
                    {n}
                  </span>
                ))}
                {pairPnl != null && (
                  <span className={`rounded border border-border px-1.5 py-0.5 font-mono text-[10px] ${pnlColor(pairPnl)}`}>
                    gabungan {formatMoney(pairPnl, currency, { sign: true })}
                  </span>
                )}
              </div>
            )}
            <p className="mt-2 text-muted">{lesson}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
