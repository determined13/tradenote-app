import { Upload } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { EmotionInsight } from "@/components/emotion-insight";
import { EquityChart } from "@/components/equity-chart";
import { PnlCalendar } from "@/components/pnl-calendar";
import { labelEmotions, summarizeEmotions } from "@/lib/analytics/psychology";
import { calendarMonth } from "@/lib/analytics/calendar";
import { computeKpis, equityCurve } from "@/lib/analytics/stats";
import { AccountSwitcher } from "@/components/account-switcher";
import { AccountCurrency } from "@/components/account-currency";
import { AdvicePanel } from "@/components/advice-panel";
import { ReviewSection } from "@/components/review-section";
import { buildInsights, overlotThreshold } from "@/lib/analytics/insights";
import { monthlyBreakdown, notableTrades, weeklyAdherence } from "@/lib/analytics/review";
import { getSelectedAccount, getSettings } from "@/lib/data";
import { dayKey, formatMoney, formatNumber, formatPercent, hourOfDay } from "@/lib/format";

export default function DashboardPage({ searchParams }: PageProps<"/">) {
  return (
    <Suspense fallback={<DashboardSkeleton />}>
      <Dashboard searchParams={searchParams} />
    </Suspense>
  );
}

async function Dashboard({ searchParams }: Pick<PageProps<"/">, "searchParams">) {
  const { bulan, akun } = await searchParams;
  const [{ accounts, account, trades }, settings] = await Promise.all([getSelectedAccount(akun), getSettings()]);
  if (!account) return <EmptyState />;
  const currency = account.currency;
  const today = dayKey(new Date());
  const month = typeof bulan === "string" && /^\d{4}-\d{2}$/.test(bulan) ? bulan : today.slice(0, 7);

  const closed = trades.filter((t) => t.status === "closed");
  if (closed.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        <AccountSwitcher accounts={accounts} currentId={account.id} basePath="/" />
        <EmptyState />
      </div>
    );
  }

  const start = account.starting_balance ?? 0;
  const kpis = computeKpis(closed, account.starting_balance);
  const curve = equityCurve(closed, start);
  const labeled = labelEmotions(closed);
  const emotions = summarizeEmotions(labeled);
  const overlot = overlotThreshold(closed);
  const notable = notableTrades(labeled, overlot);
  const months = monthlyBreakdown(labeled, dayKey);
  const weekly = weeklyAdherence(labeled, overlot, dayKey);
  const insights = buildInsights(labeled, {
    currency,
    maxTradesPerDay: settings.max_trades_per_day,
    riskPct: settings.risk_per_trade_pct,
    dayOf: dayKey,
    hourOf: hourOfDay,
  });
  const days = calendarMonth(labeled, month, dayKey);

  const pf = kpis.profitFactor === Infinity ? "∞" : formatNumber(kpis.profitFactor);
  const cards = [
    { label: "Net P&L", value: formatMoney(kpis.netPnl, currency, { sign: true }), tone: kpis.netPnl, hint: `${kpis.trades} trade tertutup` },
    {
      label: "Win rate",
      value: formatPercent(kpis.winRate),
      hint: `${kpis.wins} menang · ${kpis.losses} kalah${kpis.trades - kpis.wins - kpis.losses ? ` · ${kpis.trades - kpis.wins - kpis.losses} impas` : ""}`,
    },
    { label: "Profit factor", value: pf, hint: "Total profit ÷ total rugi", tone: kpis.profitFactor == null ? 0 : kpis.profitFactor - 1 },
    { label: "Expectancy", value: formatMoney(kpis.expectancy, currency, { sign: true }), tone: kpis.expectancy ?? 0, hint: "Rata-rata hasil per trade" },
    {
      label: "Max drawdown",
      value: formatMoney(-kpis.maxDrawdown, currency),
      tone: kpis.maxDrawdown ? -1 : 0,
      hint: kpis.maxDrawdownPct != null ? `${formatPercent(kpis.maxDrawdownPct)} dari puncak` : "Isi saldo awal akun untuk persentase",
    },
    {
      label: "Rata-rata win / loss",
      value: `${formatMoney(kpis.avgWin, currency)} / ${formatMoney(kpis.avgLoss, currency)}`,
      hint: kpis.avgWin && kpis.avgLoss ? `Rasio ${formatNumber(kpis.avgWin / Math.abs(kpis.avgLoss))} : 1` : "",
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Dashboard</h1>
          <p className="mt-1 text-sm text-muted">Semua angka dihitung otomatis dari trade yang kamu impor.</p>
        </div>
        <Link href="/impor" className="btn-ghost text-sm">
          <Upload className="size-4" /> Impor trade
        </Link>
      </header>

      <AccountSwitcher accounts={accounts} currentId={account.id} basePath="/" />
      <AccountCurrency accountId={account.id} currency={currency} />

      <section className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3">
        {cards.map((c) => (
          <div key={c.label} className="card flex flex-col gap-1 p-4">
            <span className="text-xs text-muted">{c.label}</span>
            <span
              className={`num break-words text-lg font-semibold leading-snug sm:text-xl ${c.tone == null || c.tone === 0 ? "" : c.tone > 0 ? "text-profit" : "text-loss"}`}
            >
              {c.value}
            </span>
            {c.hint && <span className="text-xs text-muted">{c.hint}</span>}
          </div>
        ))}
      </section>

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <section className="card p-5">
          <h2 className="mb-3 font-semibold">Equity curve</h2>
          <EquityChart points={curve} start={start} currency={currency} />
        </section>
        <EmotionInsight summary={emotions} currency={currency} />
      </div>

      <AdvicePanel insights={insights} />

      <ReviewSection notable={notable} months={months} weekly={weekly} currency={currency} />

      <section className="card p-5">
        <h2 className="mb-4 font-semibold">Kalender P&amp;L</h2>
        <PnlCalendar month={month} days={days} today={today} currency={currency} accountId={account.id} />
      </section>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="card mx-auto flex max-w-lg flex-col items-center gap-4 px-6 py-14 text-center">
      <Upload className="size-8 text-muted" />
      <h1 className="text-xl font-semibold">Belum ada trade</h1>
      <p className="text-sm text-muted">
        Upload screenshot History MT5 dari HP kamu. Dashboard, kalender dan deteksi emosi langsung terisi.
      </p>
      <Link href="/impor" className="btn-primary">
        Impor trade pertama
      </Link>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="flex animate-pulse flex-col gap-6" aria-busy="true" aria-label="Memuat dashboard">
      <div className="h-8 w-48 rounded bg-surface-2" />
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="card h-24" />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="card h-72" />
        <div className="card h-72" />
      </div>
      <div className="card h-96" />
    </div>
  );
}
