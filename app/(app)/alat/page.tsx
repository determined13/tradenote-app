import { BookOpen, CircleHelp, OctagonX, ShieldCheck, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { buildInsights, overlotThreshold } from "@/lib/analytics/insights";
import { labelEmotions } from "@/lib/analytics/psychology";
import { lastDayLesson, type DayLesson } from "@/lib/analytics/review";
import type { AccountCurrency } from "@/lib/types/trade";
import { AccountSwitcher } from "@/components/account-switcher";
import { getSelectedAccount, getSettings } from "@/lib/data";
import { dayKey, formatMoney, hourOfDay, pnlColor } from "@/lib/format";
import { brokerDaySummary } from "@/lib/broker-time";
import { Checklist } from "./checklist";
import { LotCalculator } from "./lot-calculator";
import { PlanCheck, type PlanContext } from "./plan-check";
import { RulesFromData } from "./rules-from-data";

export const metadata: Metadata = { title: "Checklist & Lot · TradeNote" };

export default function AlatPage({ searchParams }: PageProps<"/alat">) {
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Checklist &amp; kalkulator lot</h1>
        <p className="mt-1 text-sm text-muted">Pelajaran kemarin, aturan risiko hari ini, cek rencana trade, lalu hitung lot yang aman.</p>
      </header>
      <Suspense fallback={<div className="card h-96 animate-pulse" />}>
        <Tools searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Tools({ searchParams }: Pick<PageProps<"/alat">, "searchParams">) {
  const { akun } = await searchParams;
  const [{ accounts, account, trades }, settings] = await Promise.all([getSelectedAccount(akun), getSettings()]);
  // Rules in money (balance, daily loss) belong to the account; the rest is global.
  const currency = account?.currency ?? "USD";
  const maxDailyLoss = account?.max_daily_loss ?? null;
  const startingBalance = account?.starting_balance ?? null;
  const nowMs = new Date().getTime();
  const clock = brokerDaySummary(trades, account?.broker_utc_offset_minutes, nowMs);
  const today = clock.day ?? dayKey(new Date(nowMs));

  const closed = trades.filter((t) => t.status === "closed");
  // P&L belongs to the day a trade closed; the trade limit counts entries made today.
  const todayPnl = clock.todayPnl;
  const enteredToday = clock.todayTrades;
  const labeled = labelEmotions(closed);
  const revengeToday = clock.known ? labeled.filter((t) => t.emotion === "REVENGE TRADING" && dayKey(t.opened_at) === today).length : 0;
  const overlot = overlotThreshold(closed);
  const lesson = lastDayLesson(labeled, overlot, dayKey);
  const rules = buildInsights(labeled, {
    currency,
    maxTradesPerDay: settings.max_trades_per_day,
    riskPct: settings.risk_per_trade_pct,
    dayOf: dayKey,
    hourOf: hourOfDay,
  })
    .filter((i) => i.rule)
    .map(({ rule, title }) => ({ rule, title }));
  const lossHit = maxDailyLoss != null && todayPnl != null && todayPnl <= -maxDailyLoss;
  const countHit = settings.max_trades_per_day != null && enteredToday != null && enteredToday >= settings.max_trades_per_day;
  const stop = lossHit || countHit;

  const netPnl = closed.reduce((s, t) => s + (t.pnl ?? 0), 0);
  const balance = startingBalance != null ? Math.round((startingBalance + netPnl) * 100) / 100 : null;
  const planContext: PlanContext = {
    currency,
    balance,
    riskPct: settings.risk_per_trade_pct,
    maxDailyLoss,
    maxTradesPerDay: settings.max_trades_per_day,
    todayPnl,
    todayTrades: enteredToday,
    clockKnown: clock.known,
    nowMs,
    lastClosed: clock.lastClosed,
    overlotThreshold: overlot?.lots ?? null,
  };

  return (
    <div className="flex flex-col gap-6">
      <AccountSwitcher accounts={accounts} currentId={account?.id ?? null} basePath="/alat" />
      {lesson && <LessonCard lesson={lesson} currency={currency} />}
      <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
        <div className="flex flex-col gap-6">
          <section className="card flex flex-col gap-4 p-5">
            <h2 className="font-semibold">Aturan risiko hari ini</h2>
            <div
              className={`flex items-start gap-3 rounded-lg px-3 py-3 text-sm ${!clock.known ? "bg-accent/10 text-accent" : stop ? "bg-loss/10 text-loss" : revengeToday ? "bg-warn/10 text-warn" : "bg-profit/10 text-profit"}`}
            >
              {!clock.known ? <CircleHelp className="size-5 shrink-0" /> : stop ? <OctagonX className="size-5 shrink-0" /> : revengeToday ? <TriangleAlert className="size-5 shrink-0" /> : <ShieldCheck className="size-5 shrink-0" />}
              <p>
                {!clock.known
                  ? "Belum bisa menilai batas hari ini. Atur jam server broker di Pengaturan, atau isi kondisimu secara manual di Cek rencana trade."
                  : stop
                  ? "STOP. Batas harian sudah tercapai. Tutup chart dan lanjut besok."
                  : revengeToday
                    ? `Hati-hati: ${revengeToday} trade hari ini terdeteksi revenge trading. Ambil jeda dulu.`
                    : "Masih dalam batas aturan. Tetap disiplin."}
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <Rule
                label="P&L hari ini"
                value={formatMoney(todayPnl, currency, { sign: true })}
                limit={maxDailyLoss != null ? `batas rugi ${formatMoney(-maxDailyLoss, currency)}` : null}
                bad={lossHit}
              />
              <Rule
                label="Entry hari ini"
                value={enteredToday == null ? "–" : String(enteredToday)}
                limit={settings.max_trades_per_day != null ? `maks ${settings.max_trades_per_day}` : null}
                bad={countHit}
              />
            </dl>
            <p className="text-xs text-muted">Dihitung dari trade yang sudah diimpor. Impor trade terbaru supaya angkanya akurat.</p>
            {(maxDailyLoss == null || settings.max_trades_per_day == null) && (
              <p className="text-xs text-muted">
                Atur batas rugi harian dan jumlah trade maksimal di{" "}
                <Link href="/pengaturan" className="text-accent hover:underline">
                  Pengaturan
                </Link>
                .
              </p>
            )}
          </section>

          <section className="card flex flex-col gap-3 p-5">
            <h2 className="font-semibold">Checklist sebelum entry</h2>
            <Checklist key={`${settings.user_id}:${account?.id}:${today}`} items={settings.checklist} today={today} scope={`${settings.user_id}:${account?.id ?? "none"}`} />
          </section>

          <section className="card flex flex-col gap-3 p-5">
            <div>
              <h2 className="font-semibold">Aturan dari datamu</h2>
              <p className="mt-1 text-sm text-muted">Dihitung dari kebiasaan yang paling merugikan di akun ini.</p>
            </div>
            <RulesFromData rules={rules} checklist={settings.checklist} />
          </section>
        </div>

        <div className="flex flex-col gap-6">
        <section className="card flex flex-col gap-4 p-5">
          <div>
            <h2 className="font-semibold">Cek rencana trade</h2>
            <p className="mt-1 text-sm text-muted">
              Sebelum entry: rencanamu dinilai dari risiko per trade, batas harian dan pola emosi.
            </p>
          </div>
          <PlanCheck key={`${account?.id ?? "none"}:${account?.broker_utc_offset_minutes ?? "unknown"}:${clock.day ?? "unknown"}`} context={planContext} />
        </section>

        <section className="card flex flex-col gap-4 p-5">
          <div>
            <h2 className="font-semibold">Kalkulator lot forex &amp; gold</h2>
            <p className="mt-1 text-sm text-muted">Lot dibulatkan ke bawah supaya risiko tidak pernah melebihi rencana.</p>
          </div>
          <LotCalculator
            key={account?.id ?? "none"}
            defaultBalance={balance}
            defaultRiskPct={settings.risk_per_trade_pct}
            currency={currency}
          />
        </section>
        </div>
      </div>
    </div>
  );
}

function LessonCard({ lesson, currency }: { lesson: DayLesson; currency: AccountCurrency }) {
  const day = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${lesson.day}T00:00:00Z`),
  );
  return (
    <section className="card flex flex-col gap-3 border-accent/30 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <BookOpen className="size-4 text-accent" /> Pelajaran dari hari trading terakhir
        </h2>
        <span className="text-sm text-muted">
          {day} · {lesson.trades} trade ·{" "}
          <span className={`num ${pnlColor(lesson.net)}`}>{formatMoney(lesson.net, currency, { sign: true })}</span>
        </span>
      </div>
      {lesson.breaks.length > 0 && (
        <ul className="flex flex-wrap gap-2 text-xs">
          {lesson.breaks.map((b) => (
            <li key={b.label} className="rounded-md border border-border px-2 py-1 text-muted">
              {b.label}: {b.count} trade · <span className={pnlColor(b.pnl)}>{formatMoney(b.pnl, currency, { sign: true })}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm">
        <span className="font-semibold">Fokus sesi berikutnya: </span>
        {lesson.lesson}
      </p>
    </section>
  );
}

function Rule({ label, value, limit, bad }: { label: string; value: string; limit: string | null; bad: boolean }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`num mt-1 text-lg font-semibold ${bad ? "text-loss" : ""}`}>{value}</dd>
      {limit && <dd className="text-xs text-muted">{limit}</dd>}
    </div>
  );
}
