import { OctagonX, ShieldCheck, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { labelEmotions } from "@/lib/analytics/psychology";
import { AccountSwitcher } from "@/components/account-switcher";
import { getSelectedAccount, getSettings } from "@/lib/data";
import { dayKey, formatMoney } from "@/lib/format";
import { Checklist } from "./checklist";
import { LotCalculator } from "./lot-calculator";

export const metadata: Metadata = { title: "Checklist & Lot · TradeNote" };

export default function AlatPage({ searchParams }: PageProps<"/alat">) {
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Checklist &amp; kalkulator lot</h1>
        <p className="mt-1 text-sm text-muted">Cek aturan risiko harian sebelum entry, lalu hitung lot yang aman.</p>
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
  const today = dayKey(new Date());

  const closed = trades.filter((t) => t.status === "closed");
  const todays = closed.filter((t) => t.closed_at && dayKey(t.closed_at) === today);
  const todayPnl = Math.round(todays.reduce((s, t) => s + (t.pnl ?? 0), 0) * 100) / 100;
  const revengeToday = labelEmotions(closed).filter(
    (t) => t.emotion === "REVENGE TRADING" && dayKey(t.opened_at) === today,
  ).length;

  const lossHit = maxDailyLoss != null && todayPnl <= -maxDailyLoss;
  const countHit = settings.max_trades_per_day != null && todays.length >= settings.max_trades_per_day;
  const stop = lossHit || countHit;

  const netPnl = closed.reduce((s, t) => s + (t.pnl ?? 0), 0);
  const balance = startingBalance != null ? Math.round((startingBalance + netPnl) * 100) / 100 : null;

  return (
    <div className="flex flex-col gap-6">
      <AccountSwitcher accounts={accounts} currentId={account?.id ?? null} basePath="/alat" />
      <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
        <div className="flex flex-col gap-6">
          <section className="card flex flex-col gap-4 p-5">
            <h2 className="font-semibold">Aturan risiko hari ini</h2>
            <div
              className={`flex items-start gap-3 rounded-lg px-3 py-3 text-sm ${stop ? "bg-loss/10 text-loss" : revengeToday ? "bg-warn/10 text-warn" : "bg-profit/10 text-profit"}`}
            >
              {stop ? <OctagonX className="size-5 shrink-0" /> : revengeToday ? <TriangleAlert className="size-5 shrink-0" /> : <ShieldCheck className="size-5 shrink-0" />}
              <p>
                {stop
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
                label="Trade hari ini"
                value={String(todays.length)}
                limit={settings.max_trades_per_day != null ? `maks ${settings.max_trades_per_day}` : null}
                bad={countHit}
              />
            </dl>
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
            <Checklist items={settings.checklist} today={today} />
          </section>
        </div>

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
